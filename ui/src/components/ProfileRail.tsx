import { useState } from 'react';
import type { GrappaWindow } from '../types';
import { Avatar } from './Avatar';
import { LockIcon, UsersIcon } from './Icons';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { actionsFor, groupMembers } from '../members';
import type { MemberAction } from '../members';
import { MemberMenu } from './MemberMenu';
import { hostKey } from '../whois';

interface Props {
  window: GrappaWindow;
  /** The account's own nick, so the list can say which row is you. */
  nick: string;
  /** A verb needs a socket: the demo shows the menu read-only, i.e. not at all. */
  live?: boolean;
  /** Hosts a WHOIS has answered for, keyed `network/nick`. */
  hosts?: Record<string, string>;
  onAction?: (event: string, payload: Record<string, unknown>) => void;
}

type Tab = 'info' | 'members';

// The prefix, spelled out: a title on the badge, which carries the letter itself.
const MODE_LABEL: Record<string, Key> = {
  '~': 'rail.mode.owner',
  '&': 'rail.mode.admin',
  '@': 'rail.mode.oper',
  '%': 'rail.mode.halfop',
  '+': 'rail.mode.voice',
};

export function ProfileRail({ window, nick, live = false, hosts = {}, onAction }: Props) {
  const tr = useT();
  const [tab, setTab] = useState<Tab>(window.kind === 'channel' ? 'members' : 'info');
  const [filter, setFilter] = useState('');
  // Which nick has a menu, and where it was asked for. The point is the
  // pointer for a right-click and the row's own corner for the keyboard.
  const [menu, setMenu] = useState<{
    nick: string;
    at: { x: number; y: number };
    autofocus: boolean;
  } | null>(null);
  // Your own prefix decides what the menu may offer; the server has the last
  // word, and its `:mode` row is what the list believes.
  const myMode = window.members.find((member) => member.nick === nick)?.mode ?? '';

  // The prefix on a row, spelled out for the tooltip; a prefix this client has
  // never seen keeps its own letter instead of claiming a rank.
  const modeTitle = (mode: string) => {
    const key = MODE_LABEL[mode];
    return key ? tr(key) : mode;
  };

  const needle = filter.trim().toLowerCase();
  const groups = groupMembers(
    needle === ''
      ? window.members
      : window.members.filter((member) => member.nick.toLowerCase().includes(needle)),
  );

  return (
    <aside className="profile-rail">
      <div className="profile-head">
        <Avatar name={window.name} size={96} presence={window.presence ?? null} />
        <h3>
          <span className="truncate">{window.name}</span>
          {window.e2e && <LockIcon size={15} className="title-icon" />}
        </h3>
        <p>
          {window.network} ·{' '}
          {window.kind === 'channel' ? tr('rail.kind.channel') : tr('rail.kind.direct')}
        </p>
      </div>

      <div className="rail-tabs" role="tablist" aria-label={tr('rail.details')}>
        <button
          role="tab"
          aria-selected={tab === 'info'}
          className={tab === 'info' ? 'is-on' : ''}
          onClick={() => setTab('info')}
        >
          {tr('rail.tab.info')}
        </button>
        <button
          role="tab"
          aria-selected={tab === 'members'}
          className={tab === 'members' ? 'is-on' : ''}
          onClick={() => setTab('members')}
        >
          {tr('rail.tab.members')} <span className="tab-count">{window.members.length}</span>
        </button>
      </div>

      {tab === 'info' ? (
        <div className="rail-body">
          {window.topic && (
            <section className="rail-block">
              <h4>{tr('rail.topic')}</h4>
              <p>{window.topic}</p>
            </section>
          )}
          <section className="rail-block">
            <h4>{tr('rail.status')}</h4>
            <dl className="facts">
              <div>
                <dt>{tr('rail.encryption')}</dt>
                <dd>{window.e2e ? tr('rail.encryption.on') : tr('rail.encryption.off')}</dd>
              </div>
              <div>
                <dt>{tr('rail.notifications')}</dt>
                <dd>
                  {window.muted
                    ? tr('rail.notifications.muted')
                    : tr('rail.notifications.active')}
                </dd>
              </div>
              <div>
                <dt>{tr('rail.unread')}</dt>
                <dd>{window.unread}</dd>
              </div>
              <div>
                <dt>{tr('rail.network')}</dt>
                <dd>{window.network}</dd>
              </div>
            </dl>
          </section>
          <section className="rail-block">
            <h4>{tr('rail.note.title')}</h4>
            <p className="rail-note">{tr('rail.note.body')}</p>
          </section>
        </div>
      ) : (
        <div className="rail-body">
          <label className="member-search">
            <UsersIcon size={18} />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={
                window.members.length === 1
                  ? tr('rail.filter.one', { n: window.members.length })
                  : tr('rail.filter.other', { n: window.members.length })
              }
              aria-label={tr('rail.filterLabel')}
              spellCheck={false}
            />
          </label>
          {groups.map((group) => (
            <section className="member-group" key={group.bucket}>
              <h4>
                {group.label}
                <span className="group-count">{group.members.length}</span>
              </h4>
              <ul className="members">
                {group.members.map((member) => {
                  const actions = live
                    ? actionsFor(member, myMode, window.name, hosts[hostKey(window.network, member.nick)] ?? null)
                    : [];
                  const open = menu?.nick === member.nick;
                  // Ask for a place to open the menu, or do nothing at all when
                  // there is no socket to carry the verb.
                  const openAt = (at: { x: number; y: number }, autofocus = false) => {
                    if (actions.length === 0) return;
                    setMenu({ nick: member.nick, at, autofocus });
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
                        <Avatar name={member.nick} size={28} />
                        <span className="member-name">
                          {member.nick}
                          {member.nick === nick && (
                            <span className="you">{tr('common.you')}</span>
                          )}
                        </span>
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
                          onPick={(action: MemberAction) => onAction?.(action.event, action.payload)}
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
          {window.members.length > 0 && groups.length === 0 && (
            <p className="members-empty">{tr('rail.noMatch', { filter })}</p>
          )}
        </div>
      )}
    </aside>
  );
}
