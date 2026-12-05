import { useMemo, useRef, useState } from 'react';
import { useDialogFocus } from './dialogFocus';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { searchMembers } from '../names';
import { rosterOf } from '../members';
import type { NamesGroup } from '../members';
import { DEFAULT_RANKS } from '../isupport';
import type { GrappaWindow } from '../types';
import { CloseIcon } from './Icons';

interface Props {
  window: GrappaWindow;
  /**
   * Ask the server. `/names` is a real question again: the reply is one
   * ephemeral `names_reply` that **replaces** this window's roster, which is the
   * only thing that can correct a list the socket has only ever patched.
   */
  onAsk?: () => void;
  onClose: () => void;
}

/**
 * The roster, read as NAMES reads it.
 *
 * A channel's member rail is a column of faces; this is the same list asked as a
 * question — who is here, at what rank, and where is one particular nick among
 * them. The reading itself is the session's (`crates/tazzina-doors/src/roster.rs`,
 * `names_groups`): one heading per rung of the network's ladder, everybody else
 * last, each group alphabetical and without a nick twice. What is left here is the
 * query the reader types, and the words on a heading.
 *
 * The list is the client's own: grappa keeps it live (`members_seeded` on 366,
 * and one event per join/part/quit/mode), so this dialog does not ask the server
 * by itself — «Chiedi al server» does, and that is the one moment the roster is
 * replaced by the server's answer instead of patched by the socket.
 */
export function NamesDialog({ window, onAsk, onClose }: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  // The search field asks for the focus itself (`autoFocus`), and the trap leaves
  // it there: it only takes the keyboard when the panel has it nowhere.
  useDialogFocus(panel, onClose);

  // The rank order is the network's own: `~ & @ % +` on a PREFIX-rich ircd,
  // `@ % +` on a plain one, and the wide default until the 005 lands.
  const ranks = useMemo(() => window.ranks ?? [...DEFAULT_RANKS], [window.ranks]);
  // A window the session never decorated — a member list this webview wrote itself
  // — is one unheaded group of names, in the order it came: no rung is invented.
  const groups: NamesGroup[] = useMemo(() => {
    const roster = rosterOf(window);
    if (roster === null) {
      return window.members.length === 0
        ? []
        : [{ rank: '', nicks: window.members.map((member) => member.nick) }];
    }
    return roster.names;
  }, [window]);
  const found = useMemo(() => searchMembers(groups, query, ranks), [groups, query, ranks]);
  const shown = found.reduce((count, group) => count + group.nicks.length, 0);

  return (
    <div className="settings-backdrop" role="presentation" onClick={onClose}>
      <div
        className="settings-panel dir-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="names-title"
        tabIndex={-1}
        ref={panel}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="settings-head dir-head">
          <h2 id="names-title">
            {tr('list.namesTitle', { name: window.name, n: window.members.length })}
          </h2>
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
          <input
            className="names-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr('list.namesSearch')}
            aria-label={tr('list.namesSearch')}
            spellCheck={false}
            autoComplete="off"
            autoFocus
          />
          <p className="settings-note">
            {tr('list.namesShown', { shown, total: window.members.length })}
          </p>

          {onAsk && (
            <>
              <button type="button" className="names-ask" onClick={onAsk}>
                {tr('list.namesAsk')}
              </button>
              <span className="settings-note">{tr('list.namesAsk.note')}</span>
            </>
          )}

          {shown === 0 && <p className="dir-empty">{tr('list.namesEmpty')}</p>}

          {found.map((group) => (
            <section key={group.rank === '' ? 'plain' : group.rank} className="names-group">
              <h3>
                {group.rank === ''
                  ? tr('list.namesPlain')
                  : tr('list.namesRank', {
                      rank: group.rank,
                      label: tr(RANK_LABELS[group.rank] ?? 'list.namesPlain'),
                    })}
                <span className="names-count">{group.nicks.length}</span>
              </h3>
              <ul className="names-nicks">
                {group.nicks.map((nick) => (
                  <li key={nick}>
                    <span className="names-prefix">{group.rank}</span>
                    {nick}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}

/** What each prefix means on a channel, as catalog keys. */
const RANK_LABELS: Record<string, Key> = {
  '~': 'list.rank.owner',
  '&': 'list.rank.admin',
  '@': 'list.rank.op',
  '%': 'list.rank.halfop',
  '+': 'list.rank.voice',
};
