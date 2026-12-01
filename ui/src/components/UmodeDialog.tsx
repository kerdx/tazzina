import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { GrappaWindow } from '../types';
import { umodeRowsOf } from '../umodes';
import { CloseIcon } from './Icons';

interface Props {
  window: GrappaWindow;
  /**
   * Where the reader left the switches, one entry per row.
   *
   * The line it becomes — `+i-t`, one set, never two verbs — is the session's:
   * `tazzina_doors::compose::umode_change`. A dialog nobody touched has nothing to
   * send, and that answer is the door's too.
   */
  onApply: (wanted: Record<string, boolean>) => void;
  onClose: () => void;
}

/**
 * Our own user modes, as the network says they exist.
 *
 * Not a fixed list: the switches come from `supported_umodes_changed`, so a
 * network that would accept `+R` offers `R` and one that has never said anything
 * about `+g` does not offer it. Before the network answers, the dialog shows the
 * modes we are in and nothing else — inventing letters is how a dialog offers
 * refusals.
 *
 * The state is `umode_changed`, which is what the server pushed when the mode
 * moved (including a move made from another device). The switches arrive with the
 * window, already resolved (`crates/tazzina-doors/src/roster.rs`, `umode_rows`), and
 * the position travels up as the reader leaves it: the one fact the socket cannot
 * see is a switch they moved and have not sent, so the difference — and the
 * `+i-t` line it becomes — is `crates/tazzina-doors/src/compose.rs`.
 */
export function UmodeDialog({ window, onApply, onClose }: Props) {
  const tr = useT();
  const supported = window.supportedUmodes;
  const rows = umodeRowsOf(window);
  const [wanted, setWanted] = useState<Record<string, boolean>>({});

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

  // The rows the reader touched, as the switches hold them; everything else keeps
  // the state the server reported.
  const position = Object.fromEntries(
    rows.map((row) => [row.letter, wanted[row.letter] ?? row.on]),
  ) as Record<string, boolean>;
  // The one diff left on this side: a dialog nobody touched has nothing to send.
  const touched = Object.keys(wanted).length > 0;

  return (
    <div className="settings-backdrop" role="presentation" onClick={onClose}>
      <div
        className="settings-panel dir-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="umode-title"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <h2 id="umode-title">{tr('shell.umodeTitle')}</h2>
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
          {rows.length === 0 ? (
            // Nothing to offer is an honest answer: the network has not said
            // which letters it takes and we are in none.
            <p className="settings-note">{tr('shell.umodeNothing')}</p>
          ) : (
            <>
              <p className="settings-note">
                {supported === undefined
                  ? tr('shell.umodeNoTable')
                  : tr('shell.umodeTable', { n: rows.length })}
              </p>
              <ul className="mode-rows">
                {rows.map((row) => (
                  <li key={row.letter} className="mode-row">
                    <label>
                      <input
                        type="checkbox"
                        checked={position[row.letter] === true}
                        onChange={(event) =>
                          setWanted((current) => ({
                            ...current,
                            [row.letter]: event.target.checked,
                          }))
                        }
                      />
                      <span className="mode-letter">+{row.letter}</span>
                    </label>
                  </li>
                ))}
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
                  {touched ? tr('shell.umodeApply') : tr('shell.umodeNothingToDo')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
