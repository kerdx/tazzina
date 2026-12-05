import { useMemo, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { sortWho, WHO_COLUMNS, whoRows } from '../who';
import type { WhoColumn, WhoSort } from '../who';
import { CloseIcon } from './Icons';

interface Props {
  /** The `/who` target: a channel, a mask, or one nick. */
  target: string;
  /**
   * The roster as the frame carried it, already placed by the session
   * (`tazzina_doors::numerics::with_numerics`): every entry the server named a
   * nick for is a row with its columns and its place in the ten orders, and an
   * entry without one is not a row at all.
   */
  users: Record<string, unknown>[];
  onClose: () => void;
}

/** Column label, one catalogue key each. */
const COLUMN_LABEL: Record<WhoColumn, Key> = {
  nick: 'list.who.nick',
  identity: 'list.who.identity',
  server: 'list.who.server',
  realname: 'list.who.realname',
  channel: 'list.who.channel',
};

/**
 * The `/who` answer, as the table it is.
 *
 * `who_reply` is ephemeral — nothing about it is stored, upstream or here — so
 * the answer is a pane that is read and closed, which is what the reference
 * client's dismissable modal is. The rows of the thread still carry the answer
 * as prose; this is the same list with the columns a `/who` actually has, and
 * sortable, because «who is on that server» is a question about a column. The
 * columns, the case-insensitive order and the empty cell that always goes last
 * are the session's (`numerics::who_order`); this draws the side the reader
 * picked.
 *
 * The table scrolls, the header does not: a roster of two hundred nicks is one
 * wheel away and the column that says which one you are reading must stay put.
 */
export function WhoDialog({ target, users, onClose }: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [sort, setSort] = useState<WhoSort>({ column: 'nick', direction: 'asc' });
  // The answer opens this pane by itself when it arrives, so without the trap the
  // composer behind it stayed armed: an Enter meant for the table sent a line.
  useDialogFocus(panel, onClose);

  const rows = useMemo(() => sortWho(whoRows(users), sort), [users, sort]);

  return (
    <div className="settings-backdrop" onClick={onClose}>
      <div
        className="settings-dialog names-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="who-title"
        tabIndex={-1}
        ref={panel}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <h2 id="who-title">{tr('list.whoTitle', { target, n: rows.length })}</h2>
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
            <p className="settings-note">{tr('list.whoEmpty', { target })}</p>
          ) : (
            <div className="who-table-wrap">
              <table className="who-table">
                <thead>
                  <tr>
                    {WHO_COLUMNS.map(
                      (column) => (
                        <th
                          key={column}
                          aria-sort={
                            sort.column === column
                              ? sort.direction === 'asc'
                                ? 'ascending'
                                : 'descending'
                              : 'none'
                          }
                        >
                          <button
                            type="button"
                            className="who-sort"
                            title={tr('list.whoSort', { column: tr(COLUMN_LABEL[column]) })}
                            onClick={() =>
                              setSort((current) =>
                                current.column === column
                                  ? {
                                      column,
                                      direction: current.direction === 'asc' ? 'desc' : 'asc',
                                    }
                                  : { column, direction: 'asc' },
                              )
                            }
                          >
                            {tr(COLUMN_LABEL[column])}
                            {sort.column === column && (
                              <span className="who-arrow">{sort.direction === 'asc' ? '▲' : '▼'}</span>
                            )}
                          </button>
                        </th>
                      ),
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={`${row.nick}/${row.channel}`}>
                      <td className="who-nick">
                        {row.nick}
                        {row.modes !== '' && <span className="who-modes">{row.modes}</span>}
                      </td>
                      <td>{row.identity}</td>
                      <td>{row.server}</td>
                      <td>{row.realname}</td>
                      <td>{row.channel}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="settings-note">{tr('list.whoNote')}</p>
        </div>
      </div>
    </div>
  );
}
