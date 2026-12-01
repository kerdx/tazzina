import { describe, expect, it } from 'vitest';
import { NOTICE_KEYS, helpText, withText, type NoticeCode, type WireSlash } from './slash';
import { t } from './i18n';

/**
 * The parse itself is Rust (`tazzina_doors::slash`) and its cases left with it:
 * `crates/tazzina-doors/src/slash.rs` holds one test per line the composer can
 * produce. What is tested here is the half that is still the webview's — the
 * sentence a refusal is turned into, which is nothing but a catalogue lookup.
 */

const codes = Object.keys(NOTICE_KEYS) as NoticeCode[];

describe('withText', () => {
  it('turns a notice code into the catalogue sentence, parameters and all', () => {
    expect(withText({ kind: 'notice', code: 'needNick' })).toEqual({
      kind: 'notice',
      body: t('commands.needNick'),
    });
    // A code whose sentence interpolates the word that did not leave: the
    // parameters are the parser's, the sentence is the catalogue's.
    const noNetwork = withText({
      kind: 'notice',
      code: 'noNetwork',
      params: { word: 'op' },
    });
    expect(noNetwork.kind === 'notice' && noNetwork.body).toContain('/op');
    const notChannel = withText({
      kind: 'notice',
      code: 'notChannel',
      params: { channel: 'prova' },
    });
    expect(notChannel.kind === 'notice' && notChannel.body).toContain('prova');
  });

  it('has a sentence for every code the parser can answer with', () => {
    // One entry per `Notice` variant in `tazzina_doors::slash`: a code without a
    // catalogue entry would reach a thread as a blank row, and one whose
    // placeholder went unfilled as a visible `{word}`.
    expect(codes.length).toBe(16);
    for (const code of codes) {
      const body = t(NOTICE_KEYS[code]);
      expect(body, code).not.toBe(`commands.${code}`);
      expect(body.length, code).toBeGreaterThan(0);
    }
  });

  it('says where channels come from instead of inventing a list', () => {
    // `/list` is a real IRC verb this protocol's relay does not take; the
    // sentence has to name it, because that is the whole content of the answer.
    const list = withText({ kind: 'notice', code: 'noList' });
    expect(list.kind === 'notice' && list.body).toContain('/list');
  });

  it('reports a code it has no sentence for instead of drawing nothing', () => {
    // The Rust side can grow a `Notice` this file has not caught up with. The
    // answer then reads as a catalogue key — visibly wrong, which is a bug
    // report — rather than as an empty row, which is a mystery.
    const unknown = withText({ kind: 'notice', code: 'invented' as NoticeCode });
    expect(unknown).toEqual({ kind: 'notice', body: 'commands.invented' });
  });

  it('hands everything that is not a notice back untouched', () => {
    // The wire's own spelling: a second spelling invented here is a field the
    // shells would not recognise.
    const answers: Exclude<WireSlash, { kind: 'notice' }>[] = [
      { kind: 'text', body: 'ciao a tutti' },
      { kind: 'verb', event: 'kick', payload: { channel: '#x', nick: 'p', reason: '' } },
      { kind: 'join', channel: '#prova', key: 'segreta' },
      { kind: 'join', channel: '#prova' },
      { kind: 'part', reason: 'vado' },
      { kind: 'rejoin', key: 'parola' },
      { kind: 'decline', channel: '#altro' },
      { kind: 'query', nick: 'pippo', body: 'ciao' },
      { kind: 'names' },
      { kind: 'notify', target: '#tazzina', body: 'guarda qui' },
      { kind: 'close', nick: 'pippo' },
    ];
    for (const answer of answers) expect(withText(answer)).toEqual(answer);
  });
});

describe('helpText', () => {
  it('is the catalogue list, one line per family', () => {
    // Text, not parsing: the words are translated, so they live in `locales/`.
    expect(helpText()).toBe(t('commands.help'));
    expect(helpText()).toContain('/join');
    expect(helpText()).toContain('/help');
  });
});
