import { describe, expect, it } from 'vitest';
import {
  COLOR_KEYS,
  DEFAULT_COLORS,
  FONT_FAMILIES,
  builtinKeysOf,
  draftFromSlot,
  emptyDraft,
  expandHex,
  invalidColors,
  nameProblem,
  payloadOf,
  type ThemeDraft,
} from './themeDraft';

/**
 * The editor's model, pinned against `Grappa.Themes.TokenModel`.
 *
 * `sanitize/1` collects-or-bails over 27 keys, allowlists 8 families, and does a
 * collect-or-bail of its own over one background. The failure it hands back is a
 * single `422 validation_failed` with no field named, so the client is the only
 * place that can say *which* hex is wrong — which is what these cases check.
 */
describe('the canonical model', () => {
  it('keeps the server’s 27 keys, in its order', () => {
    expect(COLOR_KEYS).toHaveLength(27);
    expect(COLOR_KEYS[0]).toBe('bg');
    expect(COLOR_KEYS[11]).toBe('nick_0');
    expect(COLOR_KEYS[26]).toBe('nick_15');
    // Every key has a default, and every default is a valid hex: a new draft can
    // be saved without touching a single field.
    for (const key of COLOR_KEYS) expect(expandHex(DEFAULT_COLORS[key])).not.toBeNull();
  });

  it('keeps the eight-family allowlist', () => {
    expect(FONT_FAMILIES).toHaveLength(8);
    expect(FONT_FAMILIES).toContain('jetbrains-mono');
    expect(FONT_FAMILIES).not.toContain('comic-sans');
  });
});

describe('expandHex', () => {
  it('expands the short form and lowercases the long one', () => {
    expect(expandHex('#ABC')).toBe('#aabbcc');
    expect(expandHex('#AaBbCc')).toBe('#aabbcc');
    expect(expandHex('  #0a0a0a ')).toBe('#0a0a0a');
  });

  it('refuses what the server refuses', () => {
    expect(expandHex('abc')).toBeNull();
    expect(expandHex('#abcd')).toBeNull();
    expect(expandHex('rebeccapurple')).toBeNull();
    expect(expandHex('#gggggg')).toBeNull();
  });
});

describe('emptyDraft', () => {
  it('starts valid, so the first save is not a validation lesson', () => {
    const draft = emptyDraft();
    expect(invalidColors(draft)).toEqual([]);
    expect(payloadOf(draft).colors).toEqual({ ...DEFAULT_COLORS });
  });
});

describe('invalidColors', () => {
  it('names the keys, not just «invalid»', () => {
    const draft = emptyDraft();
    draft.colors.nick_7 = 'nope';
    draft.colors.accent = '#12345';
    // In the server's order, so the form marks the first field it would flag.
    expect(invalidColors(draft)).toEqual(['accent', 'nick_7']);
  });
});

describe('nameProblem', () => {
  it('is true for blank and for whitespace', () => {
    const draft = emptyDraft();
    expect(nameProblem(draft)).toBe(true);
    draft.name = '   ';
    expect(nameProblem(draft)).toBe(true);
    draft.name = 'notte';
    expect(nameProblem(draft)).toBe(false);
  });
});

describe('payloadOf', () => {
  it('sends exactly the three keys sanitize/1 reads', () => {
    const draft = emptyDraft();
    draft.name = 'notte';
    draft.fontFamily = 'iosevka';
    const payload = payloadOf(draft);
    expect(Object.keys(payload).sort()).toEqual(['background', 'colors', 'font_family']);
    expect(payload.font_family).toBe('iosevka');
    expect(Object.keys(payload.colors)).toHaveLength(27);
  });

  it('normalises the hexes on the way out, so what comes back is what was meant', () => {
    const draft = emptyDraft();
    draft.colors.bg = '#ABC';
    expect(payloadOf(draft).colors.bg).toBe('#aabbcc');
  });

  it('carries one background source at most, and never both', () => {
    const withBoth = emptyDraft();
    withBoth.background.imageId = 'abcdefghijklmnopqrstuvwxyz';
    withBoth.background.builtin = 'aurora';
    const payload = payloadOf(withBoth);
    expect(payload.background.image_id).toBe('abcdefghijklmnopqrstuvwxyz');
    expect('builtin' in payload.background).toBe(false);

    const onlyBuiltin = emptyDraft();
    onlyBuiltin.background.builtin = 'aurora';
    expect(payloadOf(onlyBuiltin).background).toEqual({
      opacity: 0.5,
      size: 'cover',
      builtin: 'aurora',
    });
  });

  it('clamps the opacity into the range the server accepts', () => {
    const draft = emptyDraft();
    draft.background.opacity = 4;
    expect(payloadOf(draft).background.opacity).toBe(1);
    draft.background.opacity = -1;
    expect(payloadOf(draft).background.opacity).toBe(0);
  });
});

describe('draftFromSlot', () => {
  const slot = {
    id: 54,
    name: 'notte',
    payload: {
      colors: { ...DEFAULT_COLORS, bg: '#123456', nick_15: '#ABCDEF' },
      font_family: 'hack',
      background: { opacity: 0.8, size: 'repeat', builtin: 'aurora', image_id: null },
      // A key the server grows later is not guessed at.
      something_new: true,
    },
  };

  it('reads back what an owned theme carries', () => {
    const draft = draftFromSlot(slot);
    expect(draft.id).toBe(54);
    expect(draft.name).toBe('notte');
    expect(draft.colors.bg).toBe('#123456');
    expect(draft.colors.nick_15).toBe('#abcdef');
    expect(draft.fontFamily).toBe('hack');
    expect(draft.background).toEqual({
      opacity: 0.8,
      size: 'repeat',
      imageId: null,
      builtin: 'aurora',
    });
  });

  it('falls back rather than blanking the form when the payload is not the model', () => {
    const draft = draftFromSlot({
      id: 1,
      name: 'x',
      payload: { colors: { bg: 'chartreuse' }, font_family: 'comic-sans' },
    });
    expect(draft.colors.bg).toBe(DEFAULT_COLORS.bg);
    expect(draft.fontFamily).toBe('mono-default');
    expect(draft.background.opacity).toBe(0.5);
  });

  it('round-trips: a draft built from a slot makes the payload it came from', () => {
    const back = payloadOf(draftFromSlot(slot));
    expect(back.colors.bg).toBe('#123456');
    expect(back.font_family).toBe('hack');
    expect(back.background).toEqual({ opacity: 0.8, size: 'repeat', builtin: 'aurora' });
  });
});

describe('builtinKeysOf', () => {
  it('reads the catalogue’s keys and ignores anything else', () => {
    expect(
      builtinKeysOf({
        backgrounds: [
          { key: 'aurora', name: 'Aurora', variant: 'dark', path: '/backgrounds/aurora.webp' },
          { key: 'dune', name: 'Dune', variant: 'light', path: '/backgrounds/dune.webp' },
          { name: 'no key' },
          'nonsense',
        ],
      }),
    ).toEqual(['aurora', 'dune']);
  });

  it('answers nothing for a shape it does not know', () => {
    expect(builtinKeysOf(null)).toEqual([]);
    expect(builtinKeysOf({ backgrounds: 'soon' })).toEqual([]);
  });
});

describe('a saved draft', () => {
  it('stays a draft the form can reopen', () => {
    const draft: ThemeDraft = emptyDraft();
    draft.name = 'notte';
    draft.colors.accent = '#FF00AA';
    const reopened = draftFromSlot({
      id: 7,
      name: draft.name,
      payload: { ...payloadOf(draft), background: { opacity: 0.5, size: 'cover' } },
    });
    expect(reopened.colors.accent).toBe('#ff00aa');
    expect(reopened.id).toBe(7);
  });
});
