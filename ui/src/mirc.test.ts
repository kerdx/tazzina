import { describe, expect, it } from 'vitest';
import { MIRC_PALETTE, hasMircCodes, mircPlainRuns, mircPlainText, parseMirc } from './mirc';

const B = '\x02';
const I = '\x1d';
const U = '\x1f';
const S = '\x1e';
const M = '\x11';
const R = '\x16';
const RESET = '\x0f';
const C = '\x03';
const H = '\x04';

describe('parseMirc', () => {
  it('turns the toggles on and off, one run per stretch', () => {
    const runs = parseMirc(`a${B}grassetto${B} normale`);
    expect(runs.map((run) => [run.text, run.bold])).toEqual([
      ['a', false],
      ['grassetto', true],
      [' normale', false],
    ]);
  });

  it('keeps every attribute independent', () => {
    const [run] = parseMirc(`${B}${I}${U}${S}${M}tutto`);
    expect(run).toMatchObject({
      text: 'tutto',
      bold: true,
      italic: true,
      underline: true,
      strikethrough: true,
      monospace: true,
    });
  });

  it('resets everything on \\x0f', () => {
    const runs = parseMirc(`${B}${I}si${RESET}no`);
    expect(runs[0]).toMatchObject({ text: 'si', bold: true, italic: true });
    expect(runs[1]).toMatchObject({ text: 'no', bold: false, italic: false });
  });

  it('resolves a palette colour, and 99 back to default', () => {
    const [red] = parseMirc(`${C}4rosso`);
    expect(red.text).toBe('rosso');
    expect(red.fg).toBe('#ff0000');
    // Palette 99 is "default": no colour, not a colour named 99.
    const [plain] = parseMirc(`${C}99normale`);
    expect(plain.text).toBe('normale');
    expect(plain.fg).toBeUndefined();
  });

  it('reads a background colour after the comma, and no digits mean default', () => {
    const [both] = parseMirc(`${C}4,12due colori`);
    expect(both).toMatchObject({ text: 'due colori', fg: '#ff0000', bg: '#0000fc' });
    // Bare `\x03` resets both.
    const runs = parseMirc(`${C}4prima${C}dopo`);
    expect(runs[0].fg).toBe('#ff0000');
    expect(runs[1]).toMatchObject({ text: 'dopo' });
    expect(runs[1].fg).toBeUndefined();
  });

  it('reads literal hex, and refuses a partial one', () => {
    const [hex] = parseMirc(`${H}ff8800arancio`);
    expect(hex).toMatchObject({ text: 'arancio', fg: '#ff8800' });
    // `\x04ff` is not a colour: a partial hex resets both, and the digits it ate
    // are part of the code — the reference client reads it the same way.
    const [partial] = parseMirc(`${H}ffresto`);
    expect(partial.text).toBe('resto');
    expect(partial.fg).toBeUndefined();
  });

  it('toggles reverse, which the renderer swaps', () => {
    const [run] = parseMirc(`${R}invertito`);
    expect(run).toMatchObject({ text: 'invertito', reverse: true });
    // Reverse is an attribute of its own: it says «swap», not which colours.
    expect(run.fg).toBeUndefined();
    expect(parseMirc(`${R}${R}normale`)[0].reverse).toBe(false);
  });

  it('leaves CTCP framing as text', () => {
    // `\x01` is not a formatting character: the boundary keeps it verbatim.
    expect(parseMirc('\x01ACTION saluta\x01')[0].text).toBe('\x01ACTION saluta\x01');
  });

  it('never produces an empty run for a trailing code', () => {
    const runs = parseMirc(`ciao${C}4`);
    expect(runs).toHaveLength(1);
    expect(runs[0].text).toBe('ciao');
  });
});

describe('the palette', () => {
  it('has the 99 codes the spec names', () => {
    expect(MIRC_PALETTE).toHaveLength(99);
    expect(MIRC_PALETTE[0]).toBe('#ffffff');
    expect(MIRC_PALETTE[4]).toBe('#ff0000');
    expect(MIRC_PALETTE[98]).toBe('#ffffff');
    // Every entry is a resolved colour, because the renderer never sees a code.
    expect(MIRC_PALETTE.every((color) => /^#[0-9a-f]{6}$/.test(color))).toBe(true);
  });
});

describe('plain text and plain runs', () => {
  it('drops the codes and keeps the words', () => {
    expect(mircPlainText(`${B}ciao${B} ${C}4mondo${RESET}`)).toBe('ciao mondo');
  });

  it('keeps the run boundaries when stripping, and nothing else', () => {
    const runs = mircPlainRuns(`${B}ciao${B}${C}4 mondo`);
    expect(runs.map((run) => run.text)).toEqual(['ciao', ' mondo']);
    expect(runs.every((run) => !run.bold && run.fg === undefined)).toBe(true);
  });

  it('says whether a body carries codes at all', () => {
    expect(hasMircCodes('niente da fare')).toBe(false);
    expect(hasMircCodes(`con ${B}grassetto`)).toBe(true);
  });
});
