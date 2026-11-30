import { useState } from 'react';
import { useT } from '../i18n';
import { aliasesSave } from '../api';
import { CloseIcon } from './Icons';

interface Props {
  server: string;
  token: string;
  /** The map as the session loaded it, `name → expansion`. */
  aliases: Record<string, string>;
  /** What came back from the server, so the composer expands with it at once. */
  onSaved: (next: Record<string, string>) => void;
}

/**
 * The identity's command aliases.
 *
 * A row is one invented word and what it expands to — `w` → `whois`, or
 * `ciao` → `msg $1 buongiorno`. The whole map is written at once (`PUT
 * /me/settings/aliases` replaces it, and an empty map clears every alias), so
 * this screen edits a working copy and saves it: a row that is half typed is not
 * a rule the server should have.
 *
 * The expansion itself is **not** here: the server validates the shape and the
 * composer expands (`alias.ts`), with `$1`…`$9`, `$N-` and `$*`. The note says
 * the grammar, because a screen that hides it makes placeholders a rumour.
 */
export function AliasList({ server, token, aliases, onSaved }: Props) {
  const tr = useT();
  const [name, setName] = useState('');
  const [expansion, setExpansion] = useState('');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const rows = Object.entries(aliases).sort(([a], [b]) => a.localeCompare(b));

  const write = (next: Record<string, string>) => {
    setError(null);
    setSaved(false);
    void aliasesSave(server, token, next)
      .then((answer) => {
        onSaved(answer.aliases ?? {});
        setSaved(true);
      })
      .catch((why: unknown) => setError(String(why)));
  };

  return (
    <div className="watch-lists">
      {rows.length === 0 ? (
        <p className="settings-note">{tr('shell.aliases.empty')}</p>
      ) : (
        <ul className="watch-rows">
          {rows.map(([key, value]) => (
            <li key={key} className="watch-row">
              <span className="alias-name">/{key}</span>
              <span className="truncate alias-expansion">{value}</span>
              <button
                type="button"
                className="watch-remove"
                aria-label={tr('shell.aliases.remove', { name: key })}
                title={tr('shell.aliases.remove', { name: key })}
                onClick={() => {
                  const next = { ...aliases };
                  delete next[key];
                  write(next);
                }}
              >
                <CloseIcon size={14} />
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="alias-add"
        onSubmit={(event) => {
          event.preventDefault();
          const key = name.trim().replace(/^\//, '').toLowerCase();
          const value = expansion.trim();
          if (key === '' || value === '') return;
          write({ ...aliases, [key]: value });
          setName('');
          setExpansion('');
        }}
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={tr('shell.aliases.name')}
          aria-label={tr('shell.aliases.name')}
          spellCheck={false}
          autoComplete="off"
        />
        <input
          value={expansion}
          onChange={(event) => setExpansion(event.target.value)}
          placeholder={tr('shell.aliases.expansion')}
          aria-label={tr('shell.aliases.expansion')}
          spellCheck={false}
          autoComplete="off"
        />
      </form>

      <p className="settings-note">{tr('shell.aliases.grammar')}</p>
      {saved && <span className="perform-saved">{tr('shell.perform.saved')}</span>}

      {error !== null && (
        <p className="settings-error">{tr('shell.aliases.refused', { reason: error })}</p>
      )}
    </div>
  );
}
