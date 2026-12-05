import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_PREFS,
  applyDisplayPrefs,
  dateFormatOf,
  dayKey,
  formatClock,
  dayStamp,
  formatDay,
  instantOf,
  prefAttributes,
  renderClock,
  renderDay,
  setLivePrefs,
  showsEventBadge,
  stripsFormatting,
  timeFormatOf,
} from './displayPrefs';

function root(): { attributes: Record<string, string>; setAttribute: (n: string, v: string) => void } {
  const attributes: Record<string, string> = {};
  return {
    attributes,
    setAttribute(name: string, value: string) {
      attributes[name] = value;
    },
  };
}

describe('the day label a separator draws', () => {
  const at = new Date(2024, 2, 9, 23, 59).getTime();

  it('follows the date_format the server stores, and the reader’s own day', () => {
    setLivePrefs({ ...DEFAULT_DISPLAY_PREFS, date_format: 'ymd' });
    expect(formatDay(at)).toBe('2024-03-09');
    setLivePrefs({ ...DEFAULT_DISPLAY_PREFS, date_format: 'dmy' });
    expect(formatDay(at)).toBe('09/03/2024');
    setLivePrefs({ ...DEFAULT_DISPLAY_PREFS, date_format: 'mdy' });
    expect(formatDay(at)).toBe('03/09/2024');
    // A row with no instant has no day, and a separator with no label is not drawn.
    expect(formatDay(undefined)).toBe('');
  });

  it('groups rows by the calendar day they happened on, not by the printed clock', () => {
    const late = new Date(2024, 2, 9, 23, 59).getTime();
    const early = new Date(2024, 2, 10, 0, 1).getTime();
    expect(dayKey(late)).not.toBe(dayKey(early));
    expect(dayKey(late)).toBe(dayKey(new Date(2024, 2, 9, 0, 1).getTime()));
    expect(dayKey(undefined)).toBe('');
  });
});

describe('DEFAULT_DISPLAY_PREFS', () => {
  it("is the server's own default, so a form never opens on zeros", () => {
    // `UserSettings.default_display_prefs/0`. A different answer here would be a
    // client writing down a configuration nobody chose.
    expect(DEFAULT_DISPLAY_PREFS).toEqual({
      time_format: 'hms',
      colored_nicklist: false,
      presence_filter: {},
      show_bottom_bar: true,
      strip_formatting: false,
      show_event_badge: false,
      bold_mentions: true,
      date_format: 'auto',
    });
  });
});

describe('prefAttributes', () => {
  it('turns the two render flags into the words the stylesheet reads', () => {
    expect(prefAttributes({ ...DEFAULT_DISPLAY_PREFS, colored_nicklist: true, bold_mentions: false })).toEqual(
      {
        'data-nicks': 'colored',
        'data-mentions': 'plain',
      },
    );
  });

  it('has a value for both, never an empty attribute', () => {
    // An attribute set to `''` is falsy in a selector, and a missing one is the
    // default: the pair is always written so «off» cannot look like «not asked».
    const attributes = prefAttributes(DEFAULT_DISPLAY_PREFS);
    expect(attributes['data-nicks']).toBe('mono');
    expect(attributes['data-mentions']).toBe('bold');
  });
});

describe('applyDisplayPrefs', () => {
  it('writes every attribute on the root it is given', () => {
    const document = root();
    applyDisplayPrefs(document, { ...DEFAULT_DISPLAY_PREFS, colored_nicklist: true });
    expect(document.attributes).toEqual({
      'data-nicks': 'colored',
      'data-mentions': 'bold',
    });
  });
});

describe('stripsFormatting', () => {
  it('follows the local choice, which the server value seeds at boot', () => {
    expect(stripsFormatting('strip')).toBe(true);
    expect(stripsFormatting('render')).toBe(false);
  });
});

describe('the two closed sets', () => {
  it('reads the words the server spells, and nothing else', () => {
    // `UserSettings.@display_time_formats` and `@display_date_formats`: a fifth
    // word is not a format this client may invent, so it falls back to the
    // server's own default rather than to a guess.
    expect(timeFormatOf('hms')).toBe('hms');
    expect(timeFormatOf('hm')).toBe('hm');
    expect(timeFormatOf('HMS')).toBe('hms');
    expect(timeFormatOf(undefined)).toBe('hms');
    for (const key of ['auto', 'dmy', 'mdy', 'ymd'] as const) {
      expect(dateFormatOf(key)).toBe(key);
    }
    expect(dateFormatOf('dmyy')).toBe('auto');
  });
});

describe('renderClock', () => {
  // 2026-11-30T09:05:07 local time.
  const at = new Date(2026, 10, 30, 9, 5, 7).getTime();

  it('draws seconds only when the format asks for them', () => {
    expect(renderClock(at, 'hms')).toBe('09:05:07');
    expect(renderClock(at, 'hm')).toBe('09:05');
  });

  it('says nothing for an instant it does not have', () => {
    expect(renderClock(0, 'hms')).toBe('');
    expect(renderClock(Number.NaN, 'hm')).toBe('');
  });
});

describe('renderDay', () => {
  const at = new Date(2026, 10, 30, 9, 5, 7).getTime();

  it('answers the field order the reader picked', () => {
    expect(renderDay(at, 'dmy', 'it-IT')).toBe('30/11/2026');
    expect(renderDay(at, 'mdy', 'it-IT')).toBe('11/30/2026');
    expect(renderDay(at, 'ymd', 'it-IT')).toBe('2026-11-30');
  });

  it('hands `auto` to the locale, and English is never month-first', () => {
    // issue 2270's bug: `en-US` on an Italian device rendered mm/dd. `en-GB` is
    // the day-first English locale this client hands `Intl`.
    expect(renderDay(at, 'auto', 'en-GB')).toBe('30/11/2026');
    expect(renderDay(at, 'auto', 'it-IT')).toBe('30/11/2026');
  });
});

describe('the live store', () => {
  const at = new Date(2026, 10, 30, 9, 5, 7).getTime();

  it('is what formatClock reads, row by row', () => {
    setLivePrefs({ ...DEFAULT_DISPLAY_PREFS, time_format: 'hm' });
    expect(formatClock(at, 'ignored')).toBe('09:05');
    setLivePrefs(DEFAULT_DISPLAY_PREFS);
    expect(formatClock(at, 'ignored')).toBe('09:05:07');
  });

  it('keeps the string a row without an instant was built with', () => {
    // A local system line, a folded digest: they carry a clock but no
    // `server_time`, and losing it would blank the column.
    expect(formatClock(undefined, '12:00')).toBe('12:00');
  });

  it('decides whether the presence tier earns a badge', () => {
    expect(showsEventBadge()).toBe(false);
    setLivePrefs({ ...DEFAULT_DISPLAY_PREFS, show_event_badge: true });
    expect(showsEventBadge()).toBe(true);
    setLivePrefs(DEFAULT_DISPLAY_PREFS);
  });
});

describe('instantOf', () => {
  it('takes seconds or milliseconds and answers milliseconds', () => {
    expect(instantOf(1_700_000_000)).toBe(1_700_000_000_000);
    expect(instantOf(1_700_000_000_000)).toBe(1_700_000_000_000);
    expect(instantOf(0)).toBe(0);
    expect(instantOf(-1)).toBe(0);
  });
});

describe('dayStamp', () => {
  // A fixed clock: a day boundary is a fact about the reader's clock, not about the build.
  const now = new Date(2026, 2, 9, 15, 30).getTime();

  it('says «today» for any hour of the reader\'s own day', () => {
    expect(dayStamp(new Date(2026, 2, 9, 0, 1).getTime(), now)).toBe('today');
    expect(dayStamp(new Date(2026, 2, 9, 23, 59).getTime(), now)).toBe('today');
  });

  it('says «yesterday» for the calendar day before, whatever the distance', () => {
    expect(dayStamp(new Date(2026, 2, 8, 23, 59).getTime(), now)).toBe('yesterday');
    expect(dayStamp(new Date(2026, 2, 8, 0, 1).getTime(), now)).toBe('yesterday');
  });

  it('says nothing for an older day, and leaves the date to the reader\'s format', () => {
    expect(dayStamp(new Date(2026, 2, 7, 23, 59).getTime(), now)).toBe('');
    expect(dayStamp(new Date(2025, 2, 9, 12, 0).getTime(), now)).toBe('');
  });

  it('counts by the calendar, not by elapsed hours', () => {
    // Fifteen minutes past midnight, a row written before midnight is «yesterday» even
    // though it is a quarter of an hour old: a client working on «within 24 hours» would
    // call it today, and the same mistake reads «today» on the night the clocks move.
    const justAfterMidnight = new Date(2026, 2, 30, 0, 15).getTime();
    expect(dayStamp(new Date(2026, 2, 29, 23, 45).getTime(), justAfterMidnight)).toBe(
      'yesterday',
    );
  });

  it('has no day for a row whose instant is missing', () => {
    expect(dayStamp(undefined, now)).toBe('');
    expect(dayStamp(0, now)).toBe('');
  });
});
