import { useState } from 'react';
import { useT } from '../i18n';
import { CloseIcon } from './Icons';

interface Props {
  /** The words grappa watches for this account, in its own order. */
  patterns: string[];
  /** Why the last write was refused, in the server's own words; null when it was not. */
  error: string | null;
  /** Add (watching=false) or remove (watching=true) a word. */
  onSet: (pattern: string, watching: boolean) => void;
}

/**
 * The keyword highlights: the words that make a line worth a mention.
 *
 * One user-wide list — not per network, unlike the notify list beside it — and
 * it has no broadcast: every add and remove answers with the whole list, so the
 * rows drawn here are always the server's answer and never a hopeful local edit.
 * A refusal is shown with the token the server used, because «non salvata» alone
 * tells the reader nothing they can act on.
 */
export function HighlightList({ patterns, error, onSet }: Props) {
  const tr = useT();
  const [draft, setDraft] = useState('');

  return (
    <div className="watch-lists">
      {patterns.length > 0 ? (
        <ul className="watch-rows">
          {patterns.map((pattern) => (
            <li key={pattern} className="watch-row">
              <span className="truncate">{pattern}</span>
              <button
                type="button"
                className="watch-remove"
                aria-label={tr('list.highlightRemove', { pattern })}
                title={tr('list.highlightRemove', { pattern })}
                onClick={() => onSet(pattern, true)}
              >
                <CloseIcon size={12} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="settings-note">{tr('list.highlightEmpty')}</p>
      )}
      <form
        className="watch-add"
        onSubmit={(event) => {
          event.preventDefault();
          const pattern = draft.trim();
          if (pattern === '') return;
          onSet(pattern, false);
          setDraft('');
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder={tr('list.highlightAdd')}
          aria-label={tr('list.highlightAdd')}
          spellCheck={false}
          autoComplete="off"
        />
      </form>
      {error !== null && (
        <p className="settings-error">{tr('list.highlightRefused', { reason: error })}</p>
      )}
    </div>
  );
}
