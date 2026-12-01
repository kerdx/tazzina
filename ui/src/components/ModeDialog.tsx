import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { DEFAULT_RANKS } from '../isupport';
import { modeRowsOf } from '../mode';
import type { ModeRow, ModeWant } from '../mode';
import type { GrappaWindow } from '../types';
import { CloseIcon } from './Icons';

interface Props {
  window: GrappaWindow;
  /**
   * What the reader asked for, one entry per row, as the switches hold it now.
   *
   * The line it becomes is a `MODE` line and it is the session's:
   * `tazzina_doors::compose::mode_change`, whose arithmetic is
   * `tazzina_core::mode::command` — the table's order, adds before removes, the value
   * only where the letter takes one. This dialog never composes it: an empty line is
   * not a request to send, and the answer for a dialog nobody touched is `null`.
   */
  onApply: (wanted: Record<string, ModeWant>) => void;
  onClose: () => void;
}

/**
 * A channel's modes, as the network says they exist.
 *
 * Not a fixed list of checkboxes: the rows arrive with the window, already resolved by
 * the fold — one letter per channel mode **this** network has, so a network with `+S`
 * offers `S` and one without `+t` does not offer `t`. Before the table arrives the
 * dialog says so instead of guessing: a toggle for a mode the ircd does not have is a
 * refusal waiting to happen, and the reader learns nothing from it.
 *
 * The current state is the 324 snapshot the server pushes after JOIN and on every
 * change (`channel_modes_changed`), so the switches show the channel as it is, not as
 * this client last saw it. What the reader moves and has not sent is the one fact the
 * socket cannot see, which is why the position travels up on «manda» instead of a
 * line: an untouched switch never moves, because nobody speaks for it.
 */
export function ModeDialog({ window, onApply, onClose }: Props) {
  const tr = useT();
  // Both come resolved with the window: the fold classified the 005 already, and the
  // rows are `compose::with_mode_rows`.
  const modes = window.modes ?? [];
  const rows = modeRowsOf(window);
  const known = modes.length > 0;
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

  // Every row as the switches hold it: what the reader moved, and what the server
  // reported for everything they did not.
  const position = Object.fromEntries(rows.map((row) => [row.letter, want(row, wanted)])) as Record<
    string,
    ModeWant
  >;
  // The one diff left on this side: a dialog nobody touched has nothing to send, and
  // saying so beats asking the door and drawing its `null`.
  const touched = Object.keys(wanted).length > 0;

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
          {!known ? (
            // The table is the point: without it there is nothing honest to offer.
            <p className="settings-note">{tr('shell.modeNoTable')}</p>
          ) : (
            <>
              <p className="settings-note">
                {window.channelModes === undefined
                  ? tr('shell.modeUnknown')
                  : tr('shell.modeTable', {
                      n: rows.length,
                      ranks: ranks.join(' '),
                    })}
              </p>
              <ul className="mode-rows">
                {rows.map((row) => {
                  const on = wantsOn(row, wanted);
                  const takes = row.kind !== 'd';
                  const held = position[row.letter];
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
                          value={typeof held === 'string' ? held : ''}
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
                  disabled={!touched}
                  onClick={() => {
                    if (touched) onApply(position);
                    onClose();
                  }}
                >
                  {touched ? tr('shell.modeApply') : tr('shell.modeNothing')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** What a row holds: the value it carries, or the switch it is. */
function want(row: ModeRow, wanted: Record<string, ModeWant>): ModeWant {
  const set = wanted[row.letter];
  if (set !== undefined) return set;
  return row.kind !== 'd' ? (row.value ?? '') : row.on;
}

/** A switch's position: what the reader set, else what the server says. */
function wantsOn(row: ModeRow, wanted: Record<string, ModeWant>): boolean {
  const set = wanted[row.letter];
  if (set === undefined) return row.on;
  if (typeof set === 'boolean') return set;
  return set.trim() !== '' || row.value !== null;
}

/** What a mode's class means, in the reader's language. */
const KIND_LABEL: Record<'a' | 'b' | 'c' | 'd', Key> = {
  a: 'shell.modeKind.a',
  b: 'shell.modeKind.b',
  c: 'shell.modeKind.c',
  d: 'shell.modeKind.d',
};
