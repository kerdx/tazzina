import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { entryFor } from '../servers';
import { hostOf } from '../doorError';
import { useT } from '../i18n';
import { addServer, dropServer, useAsDefault, useServerBook } from '../serverBook';
import { ChevronDownIcon, CloseIcon, PinIcon, PlusIcon } from './Icons';

interface Props {
  /** The address in the field right now, so the list can show which one is on. */
  current: string;
  onSelect: (url: string) => void;
}

const WIDTH = 304;
const GAP = 8;

/**
 * The address book behind the address field.
 *
 * A field is enough for one server and not for two: the reader who has a box at
 * home and an instance that is not theirs ends up retyping an address to switch.
 * So the chevron at the end of the field opens what is saved — pick one, mark one
 * as the one the app starts on, add one, drop one — and the field stays a field,
 * because typing an address nobody saved has to keep working.
 *
 * The menu is positioned from the trigger and painted `fixed`: it hangs off a
 * field inside a card inside a scrolling column, and an absolutely positioned
 * child of that column would be clipped by it exactly when the list is long.
 */
export function ServerMenu({ current, onSelect }: Props) {
  const tr = useT();
  const book = useServerBook();
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [at, setAt] = useState<{ top: number; left: number; maxHeight: number } | null>(null);
  const wrap = useRef<HTMLDivElement | null>(null);
  const pick = useRef<HTMLButtonElement | null>(null);
  const addressInput = useRef<HTMLInputElement | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setAt(null);
      return;
    }
    const place = () => {
      const box = pick.current?.getBoundingClientRect();
      if (!box) return;
      const top = box.bottom + GAP;
      const left = Math.max(GAP, Math.min(box.right - WIDTH, window.innerWidth - WIDTH - GAP));
      setAt({ top, left, maxHeight: Math.max(200, window.innerHeight - top - GAP * 2) });
    };
    place();
    window.addEventListener('resize', place);
    // Capture, because the menu hangs over a column that scrolls on its own.
    window.addEventListener('scroll', place, true);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!wrap.current?.contains(event.target as Node)) {
        setOpen(false);
        setAdding(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      setAdding(false);
      pick.current?.focus();
    };

    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (adding) addressInput.current?.focus();
  }, [adding]);

  function startAdding() {
    setAdding(true);
    setAddress(current.trim());
    setName('');
  }

  // A div, not a form: this menu opens inside the door's own form, and a form
  // inside a form has no submit of its own — the browser hands the click to the
  // outer one, which then tries to log in.
  function submit() {
    const entry = entryFor(address, name);
    if (entry.url === '') return;
    addServer(address, name);
    onSelect(entry.url);
    setName('');
    setAddress('');
    setAdding(false);
    setOpen(false);
  }

  const on = hostOf(current);
  const ticked = hostOf(book.preferred);

  return (
    <div className="server-picker" ref={wrap}>
      <button
        ref={pick}
        type="button"
        className={`input-pick ${open ? 'is-on' : ''}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={tr('door.servers')}
        title={tr('door.servers')}
        onClick={() => {
          setOpen((value) => !value);
          setAdding(false);
        }}
      >
        <ChevronDownIcon size={16} />
      </button>

      {open && at && (
        <div
          className="server-menu"
          role="group"
          aria-label={tr('door.servers')}
          style={{ top: at.top, left: at.left, maxHeight: at.maxHeight }}
        >
          <p className="server-menu-title">{tr('door.servers')}</p>

          {book.list.length === 0 ? (
            <p className="server-empty">{tr('door.servers.empty')}</p>
          ) : (
            <ul className="server-list">
              {book.list.map((entry) => (
                <li key={entry.id} className={entry.id === on ? 'is-on' : ''}>
                  <button
                    type="button"
                    className="server-row"
                    onClick={() => {
                      onSelect(entry.url);
                      setOpen(false);
                    }}
                  >
                    <span className="server-line">
                      <span className="server-name">{entry.name}</span>
                      {/* A row named after its own host would say it twice. */}
                      {entry.name !== hostOf(entry.url) && (
                        <span className="server-host">{hostOf(entry.url)}</span>
                      )}
                    </span>
                    {/* The row the app starts on says so in a word: a pin is a
                        shape, and a shape alone is still only a colour. */}
                    {entry.id === ticked && (
                      <span className="server-badge">{tr('door.servers.pinned')}</span>
                    )}
                  </button>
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

          {!adding && book.list.length > 0 && (
            <p className="server-note">{tr('door.servers.note')}</p>
          )}

          {adding ? (
            <div className="server-add">
              <label className="field">
                <span className="field-label">{tr('door.servers.name')}</span>
                <div className="input-shell">
                  <input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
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
                    ref={addressInput}
                    value={address}
                    onChange={(event) => setAddress(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.preventDefault();
                        submit();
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
                  onClick={submit}
                >
                  {tr('door.servers.save')}
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => {
                    setAdding(false);
                    setName('');
                    setAddress('');
                  }}
                >
                  {tr('common.cancel')}
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="server-new" onClick={startAdding}>
              <PlusIcon size={15} />
              {tr('door.servers.add')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
