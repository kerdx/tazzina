import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DISPLAY_PREFS,
  applyDisplayPrefs,
  prefAttributes,
  stripsFormatting,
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
