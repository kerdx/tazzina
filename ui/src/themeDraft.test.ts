import { describe, expect, it } from 'vitest';
import {
  builtinKeysOf,
  draftOf,
  modelOf,
  refusalOf,
  type ThemeDraft,
} from './themeDraft';

/**
 * What is left of the theme model in the webview: the *reading* of what
 * `crates/tazzina-doors/src/theme_model.rs` decorates onto an answer.
 *
 * The decisions themselves — 27 keys, the eight families, the hex expansion, which
 * colour is wrong — are pinned in that module's tests, because that is where they
 * are made. A reader here is only allowed to do two things: take a shape it knows,
 * and refuse one it does not.
 */
const draft: ThemeDraft = {
  id: 54,
  name: 'notte',
  colors: { bg: '#123456', nick_15: '#abcdef' },
  fontFamily: 'hack',
  background: { opacity: 0.8, size: 'repeat', imageId: null, builtin: 'aurora' },
};

describe('modelOf', () => {
  it('reads the vocabulary the door hands the form', () => {
    const model = modelOf({
      model: {
        colors: [
          { key: 'bg', default: '#0a0a0a' },
          { key: 'nick_0', default: '#ff8c8c' },
        ],
        families: ['mono-default', 'iosevka'],
        sizes: ['cover', 'repeat'],
        emptyDraft: { ...draft, id: null, name: '' },
      },
    });
    expect(model?.colors.map((token) => token.key)).toEqual(['bg', 'nick_0']);
    expect(model?.families).toContain('iosevka');
    expect(model?.sizes).toEqual(['cover', 'repeat']);
    expect(model?.emptyDraft.id).toBeNull();
    expect(model?.emptyDraft.name).toBe('');
  });

  it('answers nothing for an answer the door did not decorate', () => {
    expect(modelOf(undefined)).toBeNull();
    expect(modelOf(null)).toBeNull();
    expect(modelOf({ backgrounds: [] })).toBeNull();
  });

  it('refuses half a vocabulary rather than drawing half a form', () => {
    expect(modelOf({ model: { colors: [{ key: 'bg', default: '#0a0a0a' }] } })).toBeNull();
    expect(
      modelOf({
        model: {
          colors: [{ key: 'bg', default: '#0a0a0a' }],
          families: ['mono-default'],
          sizes: ['cover'],
        },
      }),
      // No `emptyDraft`: a new theme would open on nothing.
    ).toBeNull();
  });
});

describe('draftOf', () => {
  it('reads a row back as the form’s starting state', () => {
    expect(draftOf({ id: 54, name: 'notte', draft })).toEqual(draft);
  });

  it('says nothing for a row that carries no draft', () => {
    // Not «an empty theme»: opening one on the default palette would save it back
    // over colours nobody chose.
    expect(draftOf({ id: 54, name: 'notte', payload: { colors: {} } })).toBeNull();
    expect(draftOf(null)).toBeNull();
    // A draft with no colours, or with a family that is not a string, is not one.
    expect(draftOf({ draft: { ...draft, colors: {} } })).toBeNull();
    expect(draftOf({ draft: { ...draft, fontFamily: 7 } })).toBeNull();
  });
});

describe('builtinKeysOf', () => {
  it('reads the catalogue’s keys and ignores anything else', () => {
    expect(builtinKeysOf({ builtinKeys: ['aurora', 'dune', 3, null] })).toEqual(['aurora', 'dune']);
    expect(builtinKeysOf({ backgrounds: [{ key: 'aurora' }] })).toEqual([]);
    expect(builtinKeysOf(null)).toEqual([]);
  });
});

describe('refusalOf', () => {
  it('names the field the door refused, so the form can mark it', () => {
    expect(refusalOf(new Error('name_missing'))).toEqual({ kind: 'name' });
    expect(refusalOf(new Error('invalid_color:nick_7'))).toEqual({ kind: 'color', key: 'nick_7' });
    expect(refusalOf(new Error('invalid_font_family'))).toEqual({ kind: 'family' });
  });

  it('falls back to «a field was refused» for the server’s own 422', () => {
    // The server names no field, which is the whole reason the door checks first.
    expect(refusalOf(new Error('422 validation_failed'))).toEqual({ kind: 'refused' });
    expect(refusalOf(new Error('error sending request for url (https://example.org)'))).toEqual({
      kind: 'failed',
      detail: 'error sending request for url (https://example.org)',
    });
  });
});
