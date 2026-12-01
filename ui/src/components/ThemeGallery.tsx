import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import {
  meTheme,
  meThemeSet,
  myThemes,
  themeCopy,
  themeDelete,
  themePublish,
  themeUnpublish,
  themes,
} from '../api';
import type { ActiveTheme, ThemeSlot } from '../api';
import { applyServerTheme, setThemeColors } from '../serverTheme';
import { ThemeEditor } from './ThemeEditor';
import type { Key } from '../i18n';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** The palette's scheme, so the slot drawn is the one for this look. */
  scheme: 'dark' | 'light';
}

/**
 * The themes grappa keeps for the account.
 *
 * Two axes, two sources: this shell's own palettes live in the preferences document (`storage.ts`) and are
 * pure CSS blocks (`theme.ts`), while a theme from the gallery is a **closed
 * token vocabulary** the server stores and every client of this account reads
 * (`ThemeSlot.payload`). Choosing one writes `PUT /me/theme` — the pair, per
 * scheme — and the projection onto this shell's tokens is `serverTheme.ts`.
 *
 * «Nessuna» is a real choice and the only way back: the palette block is what
 * shows when no theme is applied, and clearing the inline properties restores it
 * with no rule to undo.
 */
export function ThemeGallery({ server, token, scheme }: Props) {
  const tr = useT();
  const [list, setList] = useState<ThemeSlot[] | null>(null);
  /** The themes this account owns — a different list from the gallery. */
  const [owned, setOwned] = useState<ThemeSlot[]>([]);
  const [active, setActive] = useState<ActiveTheme>({});
  const [error, setError] = useState<string | null>(null);
  /** The editor's subject: a theme of ours, `'new'`, or null when it is closed. */
  const [editing, setEditing] = useState<ThemeSlot | 'new' | null>(null);

  const shown = scheme === 'dark' ? active.dark : active.light;
  const fallback = scheme === 'dark' ? active.light : active.dark;
  const current = shown ?? fallback ?? null;

  const paint = useCallback((slot: ThemeSlot | null) => {
    const colors =
      slot?.payload && typeof slot.payload.colors === 'object' && slot.payload.colors !== null
        ? (slot.payload.colors as Record<string, unknown>)
        : null;
    setThemeColors(colors);
    applyServerTheme(document.documentElement, colors);
  }, []);

  // The gallery and the account's own library are two reads, and the second is
  // allowed to fail on its own: a server that does not have `/me/themes` still
  // shows the gallery.
  const reloadOwned = useCallback(() => {
    void myThemes(server, token)
      .then((answer) => setOwned(answer.themes))
      .catch(() => setOwned([]));
  }, [server, token]);

  useEffect(() => {
    void Promise.all([themes(server, token), meTheme(server, token)])
      .then(([gallery, pair]) => {
        setList(gallery.themes);
        setActive(pair);
        const slot = (scheme === 'dark' ? (pair.dark ?? pair.light) : (pair.light ?? pair.dark)) ?? null;
        paint(slot);
      })
      .catch((cause: unknown) => setError(String(cause)));
    reloadOwned();
  }, [server, token, scheme, paint, reloadOwned]);

  if (error !== null) return <p className="settings-note">{error}</p>;
  if (list === null) return null;

  const choose = (id: number | null) => {
    if (id === null) {
      // «Nessuna» clears the inline properties; the server keeps its pair, so the
      // next session puts it back — and the pane says so rather than pretending
      // the choice was erased.
      paint(null);
      return;
    }
    void meThemeSet(server, token, id)
      .then((pair) => {
        setActive(pair);
        paint((scheme === 'dark' ? (pair.dark ?? pair.light) : (pair.light ?? pair.dark)) ?? null);
      })
      .catch((cause: unknown) => setError(String(cause)));
  };

  const copy = (id: number) => {
    setError(null);
    void themeCopy(server, token, id)
      .then(() => reloadOwned())
      .catch((cause: unknown) => setError(String(cause)));
  };

  const flip = (theme: ThemeSlot) => {
    setError(null);
    void (theme.published ? themeUnpublish : themePublish)(server, token, theme.id)
      .then(() => reloadOwned())
      .catch((cause: unknown) => setError(String(cause)));
  };

  const remove = (theme: ThemeSlot) => {
    setError(null);
    void themeDelete(server, token, theme.id)
      .then(() => reloadOwned())
      .catch((cause: unknown) => setError(String(cause)));
  };

  return (
    <div className="theme-gallery">
      <p className="settings-note">{tr('shell.theme.server.note')}</p>
      <ul className="theme-list">
        <li>
          <button
            type="button"
            className={`theme-row ${current === null ? 'is-current' : ''}`}
            onClick={() => choose(null)}
          >
            <span className="theme-name">{tr('shell.theme.server.none')}</span>
            <span className="settings-note">{tr('shell.theme.server.none.note')}</span>
          </button>
        </li>
        {list.map((theme) => (
          <li key={theme.id}>
            <button
              type="button"
              className={`theme-row ${current?.id === theme.id ? 'is-current' : ''}`}
              onClick={() => choose(theme.id)}
            >
              <span className="theme-name">{theme.name}</span>
              <span className="settings-note">
                {tr('shell.theme.server.by', {
                  author: theme.author ?? tr('shell.theme.server.system'),
                })}
                {' · '}
                {theme.in_use ?? 0}
                {' '}
                {tr('shell.theme.server.inUse' as Key)}
              </span>
            </button>
            <button
              type="button"
              className="theme-copy"
              title={tr('shell.theme.copy')}
              aria-label={tr('shell.theme.copyNamed', { name: theme.name })}
              onClick={() => copy(theme.id)}
            >
              {tr('shell.theme.copyShort')}
            </button>
          </li>
        ))}
      </ul>

      {/* The account's own library: what this reader may publish, take back or
          delete. Copying is the way in — a copy is a theme of yours — and the
          original is never touched by anything here. */}
      {owned.length > 0 && (
        <>
          <p className="settings-note">{tr('shell.theme.mine.note')}</p>
          <ul className="theme-list">
            {owned.map((theme) => (
              <li key={theme.id} className="theme-row is-owned">
                <span className="theme-name">
                  {theme.name}
                  <span className="settings-note">
                    {theme.published
                      ? tr('shell.theme.mine.published')
                      : tr('shell.theme.mine.draft')}
                  </span>
                </span>
                <button type="button" className="theme-copy" onClick={() => setEditing(theme)}>
                  {tr('shell.theme.editNamed', { name: theme.name })}
                </button>
                <button type="button" className="theme-copy" onClick={() => flip(theme)}>
                  {theme.published
                    ? tr('shell.theme.mine.unpublish')
                    : tr('shell.theme.mine.publish')}
                </button>
                <button type="button" className="theme-copy" onClick={() => remove(theme)}>
                  {tr('shell.theme.mine.delete')}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      {/* Authoring, both halves: a new theme (`POST /themes`) or one of ours
          rewritten (`PATCH /themes/:id`). A theme is 27 closed tokens, so the form
          is the only place that can name a bad one before the server refuses the
          lot with a `validation_failed` that names nothing. */}
      {editing === null && (
        <button type="button" className="btn btn-link" onClick={() => setEditing('new')}>
          {tr('shell.theme.editor.title')}
        </button>
      )}
      {editing !== null && (
        <ThemeEditor
          server={server}
          token={token}
          editing={editing === 'new' ? null : editing}
          onSaved={() => {
            // A saved theme is a row in the list above; it is not worn until the
            // reader chooses it, so nothing repaints here.
            setEditing(null);
            reloadOwned();
          }}
          onCancel={() => setEditing(null)}
        />
      )}
    </div>
  );
}
