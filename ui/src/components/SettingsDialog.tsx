import { useEffect, useMemo, useRef, useState } from 'react';
import { filterPreferences, usesMenu } from '../preferences';
import type { Preference, PreferenceChoice, PreferenceGroupId, Values } from '../preferences';
import { useT } from '../i18n';
import { LANGUAGE_LABELS } from '../preferencesCopy';
import { SETTING_ICONS } from './settingIcons';
import { ChevronDownIcon } from './Icons';

interface Props {
  values: Values;
  onChange: (id: Preference['id'], value: string | boolean) => void;
  onClose: () => void;
}

/**
 * The settings screen.
 *
 * A shell, not a list of hand-written blocks: the rows come from
 * `preferences.ts`, so a new setting is one entry there and nothing here. The
 * left rail is the groups, the right pane is the rows of the chosen group, and
 * the search cuts across both — with five rows it is a convenience, with fifty
 * it is the only way in.
 *
 * Every choice is applied the moment it is picked: a settings screen with a
 * "save" button asks a question the switch has already answered.
 */
export function SettingsDialog({ values, onChange, onClose }: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<PreferenceGroupId>('look');
  const sections = useMemo(() => filterPreferences(query, tr), [query, tr]);
  const visible = sections.find((section) => section.group.id === group) ?? sections[0];
  const total = sections.reduce((count, section) => count + section.preferences.length, 0);

  useEffect(() => {
    // The panel takes the focus, not the first switch: a focus ring painted on
    // load reads as "this one is chosen", and the chosen one is already marked.
    panel.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [onClose]);

  // A search that hides the group you were looking at lands on the first group
  // that still has a match, so typing never leaves an empty pane.
  const shown = visible ?? { group: { id: group, label: 'shell.group.look' as const }, preferences: [] };

  return (
    <div className="settings-backdrop">
      <div
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={panel}
      >
        <header className="settings-head">
          <h2 id="settings-title">{tr('shell.settings.title')}</h2>
          <label className="settings-search">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr('shell.settings.search')}
              aria-label={tr('shell.settings.search')}
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="settings-close"
            onClick={onClose}
            aria-label={tr('common.close')}
          >
            Esc
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-rail" aria-label={tr('shell.settings.title')}>
            {sections.map((section) => (
              <button
                key={section.group.id}
                type="button"
                className={section.group.id === shown.group.id ? 'is-on' : ''}
                aria-current={section.group.id === shown.group.id}
                onClick={() => setGroup(section.group.id)}
              >
                {(() => {
                  const Glyph = SETTING_ICONS[section.group.icon];
                  return <Glyph size={17} className="setting-icon" />;
                })()}
                {tr(section.group.label)}
              </button>
            ))}
            {sections.length === 0 && (
              <p className="settings-empty">{tr('shell.settings.empty', { query })}</p>
            )}
          </nav>

          <div className="settings-pane">
            {shown.preferences.map((preference) => (
              <section key={preference.id} className="settings-block">
                <h3>
                  {(() => {
                    const Glyph = SETTING_ICONS[preference.icon];
                    return <Glyph size={16} className="setting-icon" />;
                  })()}
                  {tr(preference.label)}
                </h3>
                {preference.note && <p className="settings-note">{tr(preference.note)}</p>}
                {preference.kind === 'switch' ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={values[preference.id] === true}
                    className={`settings-switch ${values[preference.id] === true ? 'is-on' : ''}`}
                    onClick={() => onChange(preference.id, values[preference.id] !== true)}
                  >
                    <span className="settings-switch-track" aria-hidden="true">
                      <span className="settings-switch-knob" />
                    </span>
                    <span>{values[preference.id] === true ? tr('common.on') : tr('common.off')}</span>
                  </button>
                ) : usesMenu(preference) ? (
                  // More than three values: one line that opens, instead of a
                  // row that wraps into a paragraph.
                  <span className="settings-select">
                    <select
                      aria-label={tr(preference.label)}
                      value={String(values[preference.id] ?? '')}
                      onChange={(event) => onChange(preference.id, event.target.value)}
                    >
                      {(preference.choices ?? []).map((choice: PreferenceChoice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.selfNamed
                            ? LANGUAGE_LABELS[choice.value as 'it' | 'en']
                            : tr(choice.label)}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon size={16} className="setting-icon" />
                  </span>
                ) : (
                  <div className="settings-choices" role="group" aria-label={tr(preference.label)}>
                    {(preference.choices ?? []).map((choice: PreferenceChoice) => (
                      <button
                        key={choice.value}
                        type="button"
                        className={values[preference.id] === choice.value ? 'is-on' : ''}
                        aria-pressed={values[preference.id] === choice.value}
                        title={choice.hint ? tr(choice.hint) : undefined}
                        onClick={() => onChange(preference.id, choice.value)}
                      >
                        {choice.selfNamed ? LANGUAGE_LABELS[choice.value as 'it' | 'en'] : tr(choice.label)}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        </div>

        <footer className="settings-foot">
          <span>{tr('shell.settings.count', { n: total })}</span>
          <span className="settings-foot-note">{tr('shell.footer')}</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            {tr('common.done')}
          </button>
        </footer>
      </div>
    </div>
  );
}
