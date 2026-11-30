import { useEffect, useMemo, useRef, useState } from 'react';
import { useT } from '../i18n';
import {
  themeBackgroundFile,
  themeBackgroundUrl,
  themeBackgrounds,
  themeCreate,
  themeUpdate,
} from '../api';
import type { ThemePayload, ThemeSlot } from '../api';
import {
  COLOR_KEYS,
  FONT_FAMILIES,
  SIZE_MODES,
  builtinKeysOf,
  draftFromSlot,
  emptyDraft,
  expandHex,
  invalidColors,
  nameProblem,
  payloadOf,
} from '../themeDraft';
import type { ColorKey, ThemeDraft } from '../themeDraft';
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

/**
 * The theme editor — the one screen `POST /themes` and `PATCH /themes/:id` need.
 *
 * A theme is 27 closed colour tokens, one of eight families and a background, and
 * the server takes **all** of it: `sanitize/1` bails on a missing key with a single
 * `422 validation_failed` that names no field. So the form starts from the server's
 * own palette (`themeDraft.ts::emptyDraft`), marks the fields whose hex it cannot
 * read before sending anything, and says which one — the only place in the chain
 * that can.
 *
 * The background is two doors with one answer: bytes travel base64 to
 * `POST /themes/background`, a URL is fetched and re-hosted **by the server** and
 * answers the same `{image_id}`. Both give a slug, which is what
 * `background.image_id` then carries; the built-in catalogue is the other source
 * and its keys are carried, not resolved.
 */
export function ThemeEditor({ server, token, editing, onSaved, onCancel }: Props) {
  const tr = useT();
  const [draft, setDraft] = useState<ThemeDraft>(() =>
    editing === null ? emptyDraft() : draftFromSlot(editing),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [builtins, setBuiltins] = useState<string[]>([]);
  const [url, setUrl] = useState('');
  const file = useRef<HTMLInputElement | null>(null);

  // The catalogue is one read and it is allowed to fail: a picker with no entries
  // is the honest state of a grappa that does not ship backgrounds.
  useEffect(() => {
    void themeBackgrounds(server, token)
      .then((answer) => setBuiltins(builtinKeysOf(answer)))
      .catch(() => setBuiltins([]));
  }, [server, token]);

  const bad = useMemo(() => new Set(invalidColors(draft)), [draft]);
  const nameless = nameProblem(draft);
  const firstBad = COLOR_KEYS.find((key) => bad.has(key)) ?? null;

  const setColor = (key: ColorKey, value: string) =>
    setDraft((current) => ({ ...current, colors: { ...current.colors, [key]: value } }));

  const save = () => {
    if (busy) return;
    if (nameless) {
      setProblem(tr('shell.theme.editor.nameMissing'));
      return;
    }
    if (firstBad !== null) {
      // The server would refuse this without naming the field; naming it here is
      // the whole reason the check runs before the request.
      setProblem(tr('shell.theme.editor.badColor', { key: firstBad }));
      return;
    }
    setProblem(null);
    setBusy(true);
    const payload: ThemePayload = payloadOf(draft);
    const write =
      draft.id === null
        ? themeCreate(server, token, draft.name.trim(), payload)
        : themeUpdate(server, token, draft.id, draft.name.trim(), payload);
    void write
      .then((slot) => {
        onSaved(slot);
      })
      .catch((cause: unknown) => {
        // `validation_failed` is the one code worth spelling out: it means a field
        // was not what the server takes, and the form is where it is fixed.
        const text = cause instanceof Error ? cause.message : String(cause);
        setProblem(
          text.includes('validation_failed')
            ? tr('shell.theme.editor.refused')
            : tr('shell.theme.editor.failed', { detail: text }),
        );
      })
      .finally(() => setBusy(false));
  };

  const storeUrl = () => {
    if (busy || url.trim().length === 0) return;
    setBusy(true);
    setProblem(null);
    void themeBackgroundUrl(server, token, url.trim())
      .then((answer) => {
        setDraft((current) => ({
          ...current,
          background: {
            ...current.background,
            imageId: answer.image_id,
            builtin: null,
          },
        }));
        setUrl('');
      })
      .catch((cause: unknown) => {
        const text = cause instanceof Error ? cause.message : String(cause);
        setProblem(tr('shell.theme.editor.backgroundFailed', { detail: text }));
      })
      .finally(() => setBusy(false));
  };

  const storeFile = (picked: File | null) => {
    if (busy || picked === null) return;
    setBusy(true);
    setProblem(null);
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      // `data:image/png;base64,AAAA` — the door wants the bytes alone.
      const comma = result.indexOf(',');
      const dataB64 = comma >= 0 ? result.slice(comma + 1) : '';
      void themeBackgroundFile(server, token, picked.name, picked.type, dataB64)
        .then((answer) => {
          setDraft((current) => ({
            ...current,
            background: {
              ...current.background,
              imageId: answer.image_id,
              builtin: null,
            },
          }));
        })
        .catch((cause: unknown) => {
          const text = cause instanceof Error ? cause.message : String(cause);
          setProblem(tr('shell.theme.editor.backgroundFailed', { detail: text }));
        })
        .finally(() => setBusy(false));
    };
    reader.onerror = () => {
      setBusy(false);
      setProblem(tr('shell.theme.editor.backgroundFailed', { detail: 'FileReader' }));
    };
    reader.readAsDataURL(picked);
  };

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
          onChange={(event) => setDraft((current) => ({ ...current, name: event.target.value }))}
          aria-invalid={nameless || undefined}
          spellCheck={false}
          maxLength={64}
        />
      </label>

      <label className="field">
        <span className="field-label">{tr('shell.theme.editor.font')}</span>
        <select
          value={draft.fontFamily}
          onChange={(event) =>
            setDraft((current) => ({
              ...current,
              fontFamily: event.target.value as ThemeDraft['fontFamily'],
            }))
          }
        >
          {FONT_FAMILIES.map((family) => (
            <option key={family} value={family}>
              {family}
            </option>
          ))}
        </select>
      </label>

      {/* 27 tokens is a screenful, and the ones that are read together are kept
          together: the surfaces, the inks, then the sixteen nick colours. */}
      <div className="theme-tokens">
        {COLOR_KEYS.map((key) => (
          <label key={key} className={`theme-token ${bad.has(key) ? 'is-invalid' : ''}`}>
            <input
              type="color"
              value={expandHex(draft.colors[key]) ?? '#000000'}
              onChange={(event) => setColor(key, event.target.value)}
              aria-label={key}
            />
            <span className="theme-token-key">{key}</span>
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
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                background: { ...current.background, opacity: Number(event.target.value) },
              }))
            }
          />
        </label>
        <label className="field">
          <span className="field-label">{tr('shell.theme.editor.size')}</span>
          <select
            value={draft.background.size}
            onChange={(event) =>
              setDraft((current) => ({
                ...current,
                background: {
                  ...current.background,
                  size: event.target.value as ThemeDraft['background']['size'],
                },
              }))
            }
          >
            {SIZE_MODES.map((size) => (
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
                setDraft((current) => ({
                  ...current,
                  background: {
                    ...current.background,
                    builtin: event.target.value === '' ? null : event.target.value,
                    imageId: null,
                  },
                }))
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
              onClick={() =>
                setDraft((current) => ({
                  ...current,
                  background: { ...current.background, imageId: null, builtin: null },
                }))
              }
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
