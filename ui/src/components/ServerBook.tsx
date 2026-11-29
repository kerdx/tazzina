import { useState } from 'react';
import { hostOf } from '../doorError';
import { useT } from '../i18n';
import { addServer, dropServer, useAsDefault, useServerBook } from '../serverBook';
import { CloseIcon, PinIcon, PlusIcon } from './Icons';
import { ServerForm } from './ServerForm';

/**
 * The address book in full, as a settings row.
 *
 * The door's menu is where a server is picked while logging in; this is where the
 * list is kept. Same store (`serverBook`), so a row added here is in the field's
 * menu before the panel closes.
 *
 * The tick means «the app starts here», and it is the whole of «connect
 * automatically»: no password is written anywhere, so opening on an address is
 * what the app can honestly promise.
 */
export function ServerBook() {
  const tr = useT();
  const book = useServerBook();
  const [adding, setAdding] = useState(false);
  const ticked = hostOf(book.preferred);

  return (
    <div className="server-book">
      {book.list.length === 0 ? (
        <p className="server-empty">{tr('door.servers.empty')}</p>
      ) : (
        <ul className="server-list">
          {book.list.map((entry) => (
            <li key={entry.id} className={entry.id === ticked ? 'is-ticked' : ''}>
              <span className="server-row-text">
                <span className="server-line">
                  <span className="server-name">{entry.name}</span>
                  {/* An entry named after its own host would print the same
                      line twice: the host shows only when it adds something. */}
                  {entry.name !== hostOf(entry.url) && (
                    <span className="server-host">{hostOf(entry.url)}</span>
                  )}
                </span>
                {entry.id === ticked && (
                  <span className="server-badge">{tr('door.servers.pinned')}</span>
                )}
              </span>
              <button
                type="button"
                className={`server-flag ${entry.id === ticked ? 'is-on' : ''}`}
                aria-pressed={entry.id === ticked}
                aria-label={tr('door.servers.useDefault', { name: entry.name })}
                title={tr('door.servers.useDefault', { name: entry.name })}
                onClick={() => useAsDefault(entry.url)}
              >
                <PinIcon size={14} />
              </button>
              <button
                type="button"
                className="server-drop"
                aria-label={tr('door.servers.forget', { name: entry.name })}
                title={tr('door.servers.forget', { name: entry.name })}
                onClick={() => dropServer(entry.id)}
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      {adding ? (
        <ServerForm
          onSave={(value, name) => {
            addServer(value, name);
            setAdding(false);
          }}
          onCancel={() => setAdding(false)}
        />
      ) : (
        <button type="button" className="server-new" onClick={() => setAdding(true)}>
          <PlusIcon size={15} />
          {tr('door.servers.add')}
        </button>
      )}
    </div>
  );
}
