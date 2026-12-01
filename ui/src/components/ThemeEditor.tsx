import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import type { Key, Values } from '../i18n';
import {
  themeBackgroundFile,
  themeBackgroundUrl,
  themeBackgrounds,
  themeCreate,
  themeUpdate,
} from '../api';
import type { ThemePayload, ThemeSlot } from '../api';
import { builtinKeysOf, draftOf, modelOf, refusalOf } from '../themeDraft';
import type { Refusal, ThemeDraft, ThemeModel } from '../themeDraft';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** The theme being edited, or null for a new one. */
  editing: ThemeSlot | null;
  /** Called with the saved row: the caller reloads its own list. */
  onSaved: (slot: ThemeSlot) => void;
  onCancel: () => void;
}

/** The image types the server re-encodes; anything else is `not_raster`. */
const ACCEPTED = 'image/png,image/jpeg,image/webp,image/gif';

type Say = (key: Key, values?: Values) => string;

/**
 * The sentence for a refused write: the wording is the catalogue's, the field to
 * name is the door's.
 *
 * `shell.theme.editor.nameMissing` and `badColor` exist for this and nothing else —
 * the server's own `422 validation_failed` says a field is wrong without saying
 * which, which is the whole reason the check moved before the request.
 */
function problemOf(refusal: Refusal | null, tr: Say): string | null {
  if (refusal === null) return null;
  switch (refusal.kind) {
    case 'name':
      return tr('shell.theme.editor.nameMissing');
    case 'color':
      return tr('shell.theme.editor.badColor', { key: refusal.key });
    case 'family':
    case 'refused':
      return tr('shell.theme.editor.refused');
    default:
      return tr('shell.theme.editor.failed', { detail: refusal.detail });
  }
}

/**
 * The theme editor — the one screen `POST /themes` and `PATCH /themes/:id` need.
 *
 * A theme is 27 closed colour tokens, one of eight families and a background, and
 * the server takes **all** of it: `sanitize/1` bails on a missing key with a single
 * `422 validation_failed` that names no field. The model is therefore not this
 * form's: `crates/tazzina-doors/src/theme_model.rs` owns the vocabulary, the defaults
 * and the three checks, and hands them over through the answer this screen opens on
 * (`with_theme_model`) — the 27 keys with the default under each, the eight families,
 * the two sizes, and the draft a new theme starts from. An owned theme arrives as its
 * own `draft`.
 *
 * So the form decides nothing and knows no palette. What it does is what a form is
 * for: hold the reader's edits, and turn a refusal *code* into a sentence — the door
 * names the field (`name_missing`, `invalid_color:bg`) precisely because the server
 * does not, and that sentence is the whole reason the check runs before the request.
 *
 * The background is two doors with one answer: bytes travel base64 to
 * `POST /themes/background`, a URL is fetched and re-hosted **by the server** and
 * answers the same `{image_id}`. Both give a slug, which is what
 * `background.image_id` then carries; the built-in catalogue is the other source and
 * its keys are carried, not resolved.
 */
export function ThemeEditor({ server, token, editing, onSaved, onCancel }: Props) {
  const tr = useT();
  const [model, setModel] = useState<ThemeModel | null>(null);
  const [draft, setDraft] = useState<ThemeDraft | null>(null);
  const [builtins, setBuiltins] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [url, setUrl] = useState('');
  const file = useRef<HTMLInputElement | null>(null);

  // One read, and it is allowed to fail: a picker with no entries is the honest
  // state of a grappa that does not ship backgrounds. The vocabulary rides on it.
  useEffect(() => {
    void themeBackgrounds(server, token)
      .then((answer) => {
        setModel(modelOf(answer));
        setBuiltins(builtinKeysOf(answer));
      })
      .catch(() => {
        setModel(null);
        setBuiltins([]);
      });
  }, [server, token]);

  // The form's starting state arrives with the vocabulary: a new theme opens on the
  // server's palette, an owned one on the draft the door resolved for it. A row that
  // carries none does not open at all — opening it on the default palette would save
  // that palette back over colours nobody chose.
  useEffect(() => {
    if (model === null) return;
    setDraft(editing === null ? model.emptyDraft : draftOf(editing));
    setRefusal(null);
  }, [model, editing]);

  if (model === null || draft === null) return null;

  const show = (cause: unknown) => setRefusal(refusalOf(cause));

  const setColor = (key: string, value: string) =>
    setDraft((current) =>
      current === null ? current : { ...current, colors: { ...current.colors, [key]: value } },
    );

  const setBackground = (change: Partial<ThemeDraft['background']>) =>
    setDraft((current) =>
      current === null ? current : { ...current, background: { ...current.background, ...change } },
    );

  const save = () => {
    if (busy) return;
    setRefusal(null);
    setBusy(true);
    // The payload is the server's spelling of what the form holds: no hexes expanded
    // and no opacity clamped here, because the door runs that (`theme_model::sanitize`)
    // and refuses a field rather than repairing it.
    const payload: ThemePayload = {
      colors: draft.colors,
      font_family: draft.fontFamily,
      background: {
        opacity: draft.background.opacity,
        size: draft.background.size,
        ...(draft.background.imageId !== null ? { image_id: draft.background.imageId } : {}),
        ...(draft.background.builtin !== null ? { builtin: draft.background.builtin } : {}),
      },
    };
    const write =
      draft.id === null
        ? themeCreate(server, token, draft.name.trim(), payload)
        : themeUpdate(server, token, draft.id, draft.name.trim(), payload);
    void write
      .then((slot) => onSaved(slot))
      .catch(show)
      .finally(() => setBusy(false));
  };

  const storeUrl = () => {
    if (busy || url.trim().length === 0) return;
    setBusy(true);
    setRefusal(null);
    void themeBackgroundUrl(server, token, url.trim())
      .then((answer) => {
        setBackground({ imageId: answer.image_id, builtin: null });
        setUrl('');
      })
      .catch(show)
      .finally(() => setBusy(false));
  };

  const storeFile = (picked: File | null) => {
    if (busy || picked === null) return;
    setBusy(true);
    setRefusal(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      // `data:image/png;base64,AAAA` — the door wants the bytes alone.
      const comma = result.indexOf(',');
      const dataB64 = comma >= 0 ? result.slice(comma + 1) : '';
      void themeBackgroundFile(server, token, picked.name, picked.type, dataB64)
        .then((answer) => setBackground({ imageId: answer.image_id, builtin: null }))
        .catch(show)
        .finally(() => setBusy(false));
    };
    reader.onerror = () => {
      setBusy(false);
      show(new Error('FileReader'));
    };
    reader.readAsDataURL(picked);
  };

  const problem = problemOf(refusal, tr);

  return (
    <section className="theme-editor" aria-busy={busy || undefined}>
      <header className="theme-editor-head">
        <h3>{editing === null ? tr('shell.theme.editor.title') : tr('shell.theme.editor.edit')}</h3>
        <button type="button" className="btn btn-link" onClick={onCancel} disabled={busy}>
          {tr('shell.theme.editor.cancel')}
        </button>
      </header>

      <label className="field">
        <span className="field-label">{tr('shell.theme.editor.name')}</span>
        <input
          value={draft.name}
          onChange={(event) =>
            setDraft((current) =>
              current === null ? current : { ...current, name: event.target.value },
            )
          }
          aria-invalid={(refusal?.kind === 'name' && true) || undefined}
          spellCheck={false}
          maxLength={64}
        />
      </label>

      <label className="field">
        <span className="field-label">{tr('shell.theme.editor.font')}</span>
        <select
          value={draft.fontFamily}
          onChange={(event) =>
            setDraft((current) =>
              current === null ? current : { ...current, fontFamily: event.target.value },
            )
          }
          aria-invalid={(refusal?.kind === 'family' && true) || undefined}
        >
          {model.families.map((family) => (
            <option key={family} value={family}>
              {family}
            </option>
          ))}
        </select>
      </label>

      {/* 27 tokens is a screenful, and the ones that are read together are kept
          together: the surfaces, the inks, then the sixteen nick colours — in the
          order the model sent them, which is the server's own. */}
      <div className="theme-tokens">
        {model.colors.map((token) => (
          <label
            key={token.key}
            className={`theme-token ${
              refusal?.kind === 'color' && refusal.key === token.key ? 'is-invalid' : ''
            }`}
          >
            <input
              type="color"
              value={draft.colors[token.key] ?? token.default}
              onChange={(event) => setColor(token.key, event.target.value)}
              aria-label={token.key}
            />
            <span className="theme-token-key">{token.key}</span>
          </label>
        ))}
      </div>

      <div className="theme-background">
        <label className="field">
          <span className="field-label">{tr('shell.theme.editor.opacity')}</span>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={draft.background.opacity}
            onChange={(event) => setBackground({ opacity: Number(event.target.value) })}
          />
        </label>
        <label className="field">
          <span className="field-label">{tr('shell.theme.editor.size')}</span>
          <select
            value={draft.background.size}
            onChange={(event) => setBackground({ size: event.target.value })}
          >
            {model.sizes.map((size) => (
              <option key={size} value={size}>
                {tr(size === 'cover' ? 'shell.theme.editor.cover' : 'shell.theme.editor.repeat')}
              </option>
            ))}
          </select>
        </label>

        {builtins.length > 0 && (
          <label className="field">
            <span className="field-label">{tr('shell.theme.editor.builtin')}</span>
            <select
              value={draft.background.builtin ?? ''}
              onChange={(event) =>
                setBackground({
                  builtin: event.target.value === '' ? null : event.target.value,
                  imageId: null,
                })
              }
            >
              <option value="">{tr('shell.theme.editor.noBuiltin')}</option>
              {builtins.map((key) => (
                <option key={key} value={key}>
                  {key}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* Two doors, one answer: the server fetches the URL itself, or takes the
            bytes — and both come back as the same `image_id` slug. */}
        <div className="theme-background-doors">
          <label className="field">
            <span className="field-label">{tr('shell.theme.editor.backgroundUrl')}</span>
            <input
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://…"
              spellCheck={false}
            />
          </label>
          <button type="button" className="btn btn-link" onClick={storeUrl} disabled={busy}>
            {tr('shell.theme.editor.backgroundStore')}
          </button>
          <input
            ref={file}
            type="file"
            accept={ACCEPTED}
            className="visually-hidden"
            onChange={(event) => storeFile(event.target.files?.[0] ?? null)}
          />
          <button
            type="button"
            className="btn btn-link"
            onClick={() => file.current?.click()}
            disabled={busy}
          >
            {tr('shell.theme.editor.backgroundUpload')}
          </button>
          {(draft.background.imageId !== null || draft.background.builtin !== null) && (
            <button
              type="button"
              className="btn btn-link"
              disabled={busy}
              onClick={() => setBackground({ imageId: null, builtin: null })}
            >
              {tr('shell.theme.editor.backgroundClear')}
            </button>
          )}
        </div>
        {draft.background.imageId !== null && (
          <p className="settings-note">
            {tr('shell.theme.editor.backgroundKept', { id: draft.background.imageId })}
          </p>
        )}
      </div>

      {problem !== null && (
        <div className="alert" role="alert">
          <p>{problem}</p>
        </div>
      )}

      <button type="button" className="btn btn-primary" onClick={save} disabled={busy}>
        {draft.id === null ? tr('shell.theme.editor.create') : tr('shell.theme.editor.save')}
      </button>
      <p className="settings-note">{tr('shell.theme.editor.note')}</p>
    </section>
  );
}
