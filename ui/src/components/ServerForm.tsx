import { useEffect, useRef, useState } from 'react';
import { entryFor } from '../servers';
import { useT } from '../i18n';

interface Props {
  /** The address the field already holds: what is worth saving is usually it. */
  initialAddress?: string;
  onSave: (value: string, name: string) => void;
  onCancel: () => void;
}

/**
 * One form for saving an address, used by the door's menu and by the settings
 * panel: two places that add a server have to ask for it the same way.
 *
 * A `<div>`, never a `<form>`: both places draw it inside a form of their own (the
 * login), and a form inside a form has no submit — the click goes to the outer
 * one, which then tries to log in.
 */
export function ServerForm({ initialAddress = '', onSave, onCancel }: Props) {
  const tr = useT();
  const [name, setName] = useState('');
  const [address, setAddress] = useState(initialAddress);
  const field = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const save = () => {
    if (entryFor(address, name).url === '') return;
    onSave(address, name);
    setName('');
    setAddress('');
  };

  return (
    <div className="server-add">
      <label className="field">
        <span className="field-label">{tr('door.servers.name')}</span>
        <div className="input-shell">
          <input
            value={name}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              }
            }}
            placeholder={tr('door.servers.namePlaceholder')}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
      </label>
      <label className="field">
        <span className="field-label">{tr('door.servers.address')}</span>
        <div className="input-shell">
          <input
            ref={field}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                save();
              }
            }}
            placeholder="https://irc.example.org"
            spellCheck={false}
            autoComplete="off"
            inputMode="url"
          />
        </div>
      </label>
      <div className="server-add-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={address.trim() === ''}
          onClick={save}
        >
          {tr('door.servers.save')}
        </button>
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </div>
  );
}
