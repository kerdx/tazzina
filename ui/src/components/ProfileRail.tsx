import { useState } from 'react';
import type { GrappaWindow } from '../types';
import { Avatar } from './Avatar';
import { UsersIcon } from './Icons';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { actionsFor, rankOfNick, rankedOf, rosterOf } from '../members';
import { sameName } from '../isupport';
import type { Bucket, MemberAction, RankedMember } from '../members';
import { MemberMenu } from './MemberMenu';
import { hostKey } from '../whois';
import { isWatched, presenceOf } from '../watch';
import type { WatchState } from '../watch';

interface Props {
  window: GrappaWindow;
  /** The account's own nick, so the list can say which row is you. */
  nick: string;
  /** Hosts a WHOIS has answered for, keyed `network/nick`. */
  hosts?: Record<string, string>;
  /** The watch lists and presence, keyed by network id. */
  watch?: WatchState;
  /** Watch/unwatch this nick on the window's network. */
  onWatch?: (nick: string) => void;
  onAction?: (event: string, payload: Record<string, unknown>) => void;
}

// The prefix, spelled out: a title on the badge, which carries the letter itself.
const MODE_LABEL: Record<string, Key> = {
  '~': 'rail.mode.owner',
  '&': 'rail.mode.admin',
  '@': 'rail.mode.oper',
  '%': 'rail.mode.halfop',
  '+': 'rail.mode.voice',
};

// The catalog keys, not the words: the language is read when a heading is made.
const BUCKET_LABEL: Record<Bucket, Key> = {
  staff: 'rail.group.staff',
  voice: 'rail.group.voice',
  member: 'rail.group.member',
};

/** One section of the rail: a heading, and the rows under it. */
interface Section {
  key: string;
  label: string;
  members: RankedMember[];
}

export function ProfileRail({ window, nick, hosts = {}, watch, onWatch, onAction }: Props) {
  const tr = useT();
  // The filter and the open menu belong to the window they were used in. This
  // component outlives a switch (its parent holds no `key`), so both are filed
  // under the window's id: a channel the reader never typed in draws its whole
  // list, instead of the half somebody filtered in the channel before it.
  const [filter, setFilter] = useState<{ window: string; text: string }>({
    window: window.id,
    text: '',
  });
  // Which nick has a menu, and where it was asked for. The point is the
  // pointer for a right-click and the row's own corner for the keyboard.
  const [menu, setMenu] = useState<{
    window: string;
    nick: string;
    at: { x: number; y: number };
    autofocus: boolean;
  } | null>(null);
  // Your own rung decides what the menu may offer; the server has the last word,
  // and its `:mode` row is what the list believes. Both the rung and the headings
  // arrive with the window (`crates/tazzina-doors/src/roster.rs`, `with_roster`).
  // What this network calls the session, not what the account is called somewhere else:
  // a bouncer's second connection has its own nick, and its own rank.
  const mine = rankOfNick(window, window.ownNick ?? nick);
  const roster = rosterOf(window);

  // The prefix on a row, spelled out for the tooltip; a prefix this client has
  // never seen keeps its own letter instead of claiming a rank.
  const modeTitle = (mode: string) => {
    const key = MODE_LABEL[mode];
    return key ? tr(key) : mode;
  };

  const typed = filter.window === window.id ? filter.text : '';
  const needle = typed.trim().toLowerCase();
  const shown = (members: RankedMember[]) =>
    needle === ''
      ? members
      : members.filter((member) => member.nick.toLowerCase().includes(needle));

  // One section per heading the session sent, each a span of the order it sorted. A
  // window it never decorated — a member list this webview wrote itself — is drawn
  // under the one heading a list with no ranks can honestly carry, rather than
  // guessed into three.
  const sections: Section[] = (
    roster === null
      ? [{ key: 'all', label: tr('rail.group.member'), members: shown(rankedOf(window)) }]
      : roster.groups.map((group) => ({
          key: group.bucket,
          label: tr(BUCKET_LABEL[group.bucket]),
          members: shown(rankedOf(window).slice(group.from, group.to)),
        }))
  ).filter((section) => section.members.length > 0);

  return (
    <aside className="profile-rail">
      <div className="rail-body">
        <label className="member-search">
          <UsersIcon size={18} />
          <input
            value={typed}
            onChange={(event) => setFilter({ window: window.id, text: event.target.value })}
            placeholder={
              window.members.length === 1
                ? tr('rail.filter.one', { n: window.members.length })
                : tr('rail.filter.other', { n: window.members.length })
            }
            aria-label={tr('rail.filterLabel')}
            spellCheck={false}
          />
        </label>
        {sections.map((section) => (
          <section className="member-group" key={section.key}>
            <h4>
              {section.label}
              <span className="group-count">{section.members.length}</span>
            </h4>
            <ul className="members">
              {section.members.map((member) => {
                const actions =
                  roster === null
                    ? []
                    : actionsFor(
                        roster.menu,
                        mine,
                        member,
                        window.name,
                        hosts[hostKey(window.network, member.nick)] ?? null,
                      );
                // The watch row is not a verb: it goes to REST, so it is
                // appended here and picked apart in onPick below. A watched
                // nick says so in its label, so the row reads as a toggle.
                const watching =
                  watch !== undefined && isWatched(watch, window.networkId, member.nick);
                if (onWatch) {
                  actions.push({
                    event: 'watch',
                    label: watching ? tr('rail.action.unwatch') : tr('rail.action.watch'),
                    payload: { nick: member.nick },
                    enabled: true,
                  });
                }
                const presence =
                  watch !== undefined ? presenceOf(watch, window.networkId, member.nick) : null;
                const open = menu?.window === window.id && menu.nick === member.nick;
                // Ask for a place to open the menu, or do nothing at all when
                // there is no socket to carry the verb.
                const openAt = (at: { x: number; y: number }, autofocus = false) => {
                  if (actions.length === 0) return;
                  setMenu({ window: window.id, nick: member.nick, at, autofocus });
                };
                return (
                  <li key={member.nick} className={open ? 'is-open' : ''}>
                    <button
                      type="button"
                      className="member-row"
                      disabled={actions.length === 0}
                      aria-haspopup={actions.length > 0 ? 'menu' : undefined}
                      aria-expanded={actions.length > 0 ? open : undefined}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openAt({ x: event.clientX, y: event.clientY });
                      }}
                      onClick={(event) => {
                        // Left-click keeps the old door open; a right-click is
                        // the one a mouse expects on a nick.
                        const rect = event.currentTarget.getBoundingClientRect();
                        openAt({ x: rect.left + 12, y: rect.bottom });
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'Enter' && event.key !== ' ') return;
                        event.preventDefault();
                        const rect = event.currentTarget.getBoundingClientRect();
                        openAt({ x: rect.left + 12, y: rect.bottom }, true);
                      }}
                    >
                      <Avatar
                        name={member.nick}
                        size={28}
                        presence={
                          watching && presence !== null
                            ? presence === 'online'
                              ? 'online'
                              : 'offline'
                            : null
                        }
                      />
                      <span className="member-name">
                        {member.nick}
                        {/* The row that is me: the nick **this network** knows the
                            session by, folded the way the network folds names. The
                            account's nick is one string and a second network has
                            another, so comparing it byte for byte marked a stranger
                            «tu» and left the reader unmarked. */}
                        {sameName(
                          member.nick,
                          window.ownNick ?? nick,
                          window.isupport?.casemapping,
                        ) && <span className="you">{tr('common.you')}</span>}
                      </span>
                      {watching && (
                        <span
                          className="member-watch"
                          title={tr('rail.presence', { nick: member.nick, state: presence ?? 'unknown' })}
                        >
                          {tr('rail.watched')}
                        </span>
                      )}
                      {member.mode && (
                        <span className="member-mode" title={modeTitle(member.mode)}>
                          {member.mode}
                        </span>
                      )}
                    </button>
                    {open && menu !== null && (
                      <MemberMenu
                        nick={member.nick}
                        actions={actions}
                        at={menu.at}
                        autofocus={menu.autofocus}
                        onClose={() => setMenu(null)}
                        onPick={(action: MemberAction) => {
                          if (action.event === 'watch') {
                            onWatch?.(String(action.payload.nick ?? ''));
                            return;
                          }
                          onAction?.(action.event, action.payload);
                        }}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {window.members.length === 0 && (
          <p className="members-empty">{tr('rail.empty')}</p>
        )}
        {window.members.length > 0 && sections.length === 0 && (
          <p className="members-empty">{tr('rail.noMatch', { filter: typed })}</p>
        )}
      </div>
    </aside>
  );
}
