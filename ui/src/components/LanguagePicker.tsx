import { LOCALES, useT } from '../i18n';
import type { Locale } from '../i18n';

interface Props {
  locale: Locale;
  onLocale: (locale: Locale) => void;
}

/**
 * The two languages, as a pill.
 *
 * One control in two places — the door and the top of the settings panel —
 * because the reader who cannot read the app needs the same thing on both
 * screens, and two hand-written switches would drift. Each language names
 * itself in its own language, which is the only label a reader is sure to
 * recognise.
 */
export function LanguagePicker({ locale, onLocale }: Props) {
  const tr = useT();
  return (
    <div className="language-pill" role="group" aria-label={tr('shell.language.title')}>
      {LOCALES.map((option) => (
        <button
          key={option.id}
          type="button"
          className={locale === option.id ? 'is-on' : ''}
          aria-pressed={locale === option.id}
          onClick={() => onLocale(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
