import { useState } from 'react';
import type { GrappaWindow } from '../types';
import { Avatar } from './Avatar';
import { LockIcon, UsersIcon } from './Icons';
import { groupMembers } from '../members';

interface Props {
  window: GrappaWindow;
  /** The account's own nick, so the list can say which row is you. */
  nick: string;
}

type Tab = 'info' | 'members';

const MODE_LABEL: Record<string, string> = {
  '~': 'owner',
  '&': 'admin',
  '@': 'operatore',
  '%': 'halfop',
  '+': 'voice',
};

export function ProfileRail({ window, nick }: Props) {
  const [tab, setTab] = useState<Tab>(window.kind === 'channel' ? 'members' : 'info');
  const [filter, setFilter] = useState('');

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
          {window.network} · {window.kind === 'channel' ? 'canale' : 'messaggio diretto'}
        </p>
      </div>

      <div className="rail-tabs" role="tablist" aria-label="Dettagli">
        <button
          role="tab"
          aria-selected={tab === 'info'}
          className={tab === 'info' ? 'is-on' : ''}
          onClick={() => setTab('info')}
        >
          Info
        </button>
        <button
          role="tab"
          aria-selected={tab === 'members'}
          className={tab === 'members' ? 'is-on' : ''}
          onClick={() => setTab('members')}
        >
          Membri <span className="tab-count">{window.members.length}</span>
        </button>
      </div>

      {tab === 'info' ? (
        <div className="rail-body">
          {window.topic && (
            <section className="rail-block">
              <h4>Topic</h4>
              <p>{window.topic}</p>
            </section>
          )}
          <section className="rail-block">
            <h4>Stato</h4>
            <dl className="facts">
              <div>
                <dt>Cifratura</dt>
                <dd>{window.e2e ? 'end-to-end' : 'nessuna'}</dd>
              </div>
              <div>
                <dt>Notifiche</dt>
                <dd>{window.muted ? 'silenziate' : 'attive'}</dd>
              </div>
              <div>
                <dt>Non letti</dt>
                <dd>{window.unread}</dd>
              </div>
              <div>
                <dt>Rete</dt>
                <dd>{window.network}</dd>
              </div>
            </dl>
          </section>
          <section className="rail-block">
            <h4>Il client non inventa</h4>
            <p className="rail-note">
              Stato di consegna e «sta scrivendo» non esistono su IRC: qui non compaiono, invece di
              essere simulati.
            </p>
          </section>
        </div>
      ) : (
        <div className="rail-body">
          <label className="member-search">
            <UsersIcon size={18} />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder={`Filtra ${window.members.length} membri`}
              aria-label="Filtra i membri"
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
                {group.members.map((member) => (
                  <li key={member.nick}>
                    <Avatar name={member.nick} size={28} />
                    <span className="member-name">
                      {member.nick}
                      {member.nick === nick && <span className="you">tu</span>}
                    </span>
                    {member.mode && (
                      <span className="member-mode" title={MODE_LABEL[member.mode] ?? member.mode}>
                        {member.mode}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ))}
          {window.members.length === 0 && (
            <p className="members-empty">Nessun membro mappato per questa finestra.</p>
          )}
          {window.members.length > 0 && groups.length === 0 && (
            <p className="members-empty">Nessun membro corrisponde a «{filter}».</p>
          )}
        </div>
      )}
    </aside>
  );
}
