import { useEffect, useMemo, useState } from 'react';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { DEFAULT_RANKS } from '../isupport';
import { modeCommand, modeRows } from '../mode';
import type { ModeWant } from '../mode';
import type { GrappaWindow } from '../types';
import { CloseIcon } from './Icons';

interface Props {
  window: GrappaWindow;
  /** Send the computed `MODE` line: one verb, the caller's door. */
  onApply: (change: { modes: string; params: string[] }) => void;
  onClose: () => void;
}

/**
 * A channel's modes, as the network says they exist.
 *
 * Not a fixed list of checkboxes: the letters come from the network's own 005
 * table (`isupport.ts`), so a network with `+S` offers `S` and one without
 * `+t` does not offer `t`. Before the table arrives the dialog says so instead
 * of guessing — a toggle for a mode the ircd does not have is a refusal waiting
 * to happen, and the reader learns nothing from it.
 *
 * The current state is the 324 snapshot the server pushes after JOIN and on
 * every change (`channel_modes_changed`), so the switches show the channel as it
 * is, not as this client last saw it. The line is computed from the difference
 * (`mode.ts`), which is why an untouched switch never travels.
 */
export function ModeDialog({ window, onApply, onClose }: Props) {
  const tr = useT();
  // Both come resolved with the window: the fold classified the 005 already.
  const modes = window.modes ?? [];
  const state = window.channelModes ?? null;
  const rows = useMemo(() => modeRows(modes, state), [modes, state]);
  const [wanted, setWanted] = useState<Record<string, ModeWant>>({});

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  // The rows the reader touched, as the toggles hold them; everything else keeps
  // the value the server reported.
  const want = (letter: string, current: boolean): ModeWant =>
    wanted[letter] ??
    (rows.find((row) => row.letter === letter)?.kind !== 'd'
      ? (state?.params[letter] ?? '')
      : current);

  const change = modeCommand(modes, state, Object.fromEntries(rows.map((row) => [row.letter, want(row.letter, row.on)])));

  const set = (letter: string, value: ModeWant) =>
    setWanted((current) => ({ ...current, [letter]: value }));

  const ranks = window.ranks ?? [...DEFAULT_RANKS];

  return (
    <div className="settings-backdrop" role="presentation" onClick={onClose}>
      <div
        className="settings-panel dir-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="mode-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <h2 id="mode-title">{tr('shell.modeTitle', { name: window.name })}</h2>
          <button
            type="button"
            className="settings-close"
            aria-label={tr('common.close')}
            onClick={onClose}
          >
            <CloseIcon size={14} />
          </button>
        </header>

        <div className="settings-body dir-body">
          {modes.length === 0 ? (
            // The table is the point: without it there is nothing honest to offer.
            <p className="settings-note">{tr('shell.modeNoTable')}</p>
          ) : (
            <>
              <p className="settings-note">
                {state === null ? tr('shell.modeUnknown') : tr('shell.modeTable', {
                  n: rows.length,
                  ranks: ranks.join(' '),
                })}
              </p>
              <ul className="mode-rows">
                {rows.map((row) => {
                  const on = wantsOn(row.letter, row.on, wanted, row.value);
                  const takes = modes.find((letter) => letter.letter === row.letter)?.takesArgument === true;
                  return (
                    <li key={row.letter} className="mode-row">
                      <label>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={(event) => set(row.letter, event.target.checked)}
                        />
                        <span className="mode-letter">+{row.letter}</span>
                        <span className="mode-kind">{tr(KIND_LABEL[row.kind])}</span>
                      </label>
                      {takes && on && (
                        <input
                          type="text"
                          className="mode-value"
                          value={String(want(row.letter, row.on) ?? '')}
                          spellCheck={false}
                          autoComplete="off"
                          aria-label={tr('shell.modeValue', { letter: row.letter })}
                          placeholder={tr('shell.modeValuePlaceholder', { letter: row.letter })}
                          onChange={(event) => set(row.letter, event.target.value)}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>

              <div className="perform-actions">
                <button
                  type="button"
                  className="perform-save"
                  disabled={change === null}
                  onClick={() => {
                    if (change !== null) onApply(change);
                    onClose();
                  }}
                >
                  {change === null ? tr('shell.modeNothing') : tr('shell.modeApply', { modes: change.modes })}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** A switch's position: what the reader set, else what the server says. */
function wantsOn(
  letter: string,
  current: boolean,
  wanted: Record<string, ModeWant>,
  value: string | null,
): boolean {
  const want = wanted[letter];
  if (want === undefined) return current;
  if (typeof want === 'boolean') return want;
  return want.trim() !== '' || value !== null;
}

/** What a mode's class means, in the reader's language. */
const KIND_LABEL: Record<'a' | 'b' | 'c' | 'd', Key> = {
  a: 'shell.modeKind.a',
  b: 'shell.modeKind.b',
  c: 'shell.modeKind.c',
  d: 'shell.modeKind.d',
};
