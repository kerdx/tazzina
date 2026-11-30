/**
 * The mIRC control codes, and what they mean.
 *
 * IRC has no markup spec: mIRC's control characters are what every client and
 * most ircds understand, and they **do** arrive in bodies (`\x02` bold, `\x03`
 * colours). The reference client parses them in `lib/mircFormat.ts`, and this is
 * the same set, taken with the reasons:
 *
 * - `\x02` bold, `\x1d` italic, `\x1f` underline, `\x1e` strike, `\x11`
 *   monospace, `\x16` reverse, `\x0f` reset everything — each a **toggle**;
 * - `\x03[fg[,bg]]` a palette colour: one or two digits, `99` meaning default,
 *   and no digits at all meaning «both back to default»;
 * - `\x04[rrggbb[,rrggbb]]` the same for literal hex, `\x04` alone resetting;
 * - `\x01` (CTCP) is **not** a formatting character and is left as text: the
 *   scrollback boundary keeps it verbatim, and this parser does not touch it.
 *
 * Colour resolution happens here, not in the renderer: a run carries an
 * already-resolved `#rrggbb`, so the drawing layer never learns the palette.
 */

/** The 99 mIRC colours, indexed by code. `99` is "default" and has no entry. */
export const MIRC_PALETTE: readonly string[] = [
  // 0-15: the classic mIRC defaults.
  '#ffffff', '#000000', '#00007f', '#009300', '#ff0000', '#7f0000', '#9c009c', '#fc7f00',
  '#ffff00', '#00fc00', '#009393', '#00ffff', '#0000fc', '#ff00ff', '#7f7f7f', '#d2d2d2',
  // 16-98: the extended palette of the modern IRC formatting spec.
  '#470000', '#472100', '#474700', '#324700', '#004700', '#00472c', '#004747', '#002747',
  '#000047', '#2e0047', '#470047', '#47002a', '#740000', '#743a00', '#747400', '#517400',
  '#007400', '#007449', '#007474', '#004074', '#000074', '#4b0074', '#740074', '#740045',
  '#b50000', '#b56300', '#b5b500', '#7db500', '#00b500', '#00b571', '#00b5b5', '#0063b5',
  '#0000b5', '#7500b5', '#b500b5', '#b5006b', '#ff0000', '#ff8c00', '#ffff00', '#b2ff00',
  '#00ff00', '#00ffa0', '#00ffff', '#008cff', '#0000ff', '#a500ff', '#ff00ff', '#ff0098',
  '#ff5959', '#ffb459', '#ffff71', '#cfff60', '#6fff6f', '#65ffc9', '#6dffff', '#59b4ff',
  '#5959ff', '#c459ff', '#ff66ff', '#ff59bc', '#ff9c9c', '#ffd39c', '#ffff9c', '#e2ff9c',
  '#9cff9c', '#9cffdb', '#9cffff', '#9cd3ff', '#9c9cff', '#dc9cff', '#ff9cff', '#ff94d3',
  '#000000', '#131313', '#282828', '#363636', '#4d4d4d', '#656565', '#818181', '#9f9f9f',
  '#bcbcbc', '#e2e2e2', '#ffffff',
];

/** One stretch of text with the attribute state that applies to it. */
export interface MircRun {
  text: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  monospace: boolean;
  reverse: boolean;
  /** A resolved `#rrggbb`, or absent for the reader's own ink/paper. */
  fg?: string;
  bg?: string;
}

interface State {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  monospace: boolean;
  reverse: boolean;
  fg?: string;
  bg?: string;
}

const INITIAL: State = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  monospace: false,
  reverse: false,
};

const BOLD = 0x02;
const COLOR = 0x03;
const HEX_COLOR = 0x04;
const RESET = 0x0f;
const MONOSPACE = 0x11;
const REVERSE = 0x16;
const ITALIC = 0x1d;
const STRIKE = 0x1e;
const UNDERLINE = 0x1f;

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}

function isHex(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x46) ||
    (code >= 0x61 && code <= 0x66)
  );
}

/** A palette code → its colour. `99` (default) and anything unknown → nothing. */
function paletteColor(digits: string): string | undefined {
  const index = Number(digits);
  return Number.isFinite(index) ? MIRC_PALETTE[index] : undefined;
}

/**
 * The body as runs.
 *
 * Empty text never becomes a run: a colour code at the end of a line must not
 * paint an empty span.
 */
export function parseMirc(body: string): MircRun[] {
  const runs: MircRun[] = [];
  let state: State = { ...INITIAL };
  let buffer = '';
  let index = 0;

  const flush = () => {
    if (buffer === '') return;
    runs.push({
      text: buffer,
      bold: state.bold,
      italic: state.italic,
      underline: state.underline,
      strikethrough: state.strikethrough,
      monospace: state.monospace,
      reverse: state.reverse,
      ...(state.fg === undefined ? {} : { fg: state.fg }),
      ...(state.bg === undefined ? {} : { bg: state.bg }),
    });
    buffer = '';
  };

  while (index < body.length) {
    const code = body.charCodeAt(index);

    if (code === BOLD) {
      flush();
      state = { ...state, bold: !state.bold };
      index += 1;
      continue;
    }
    if (code === ITALIC) {
      flush();
      state = { ...state, italic: !state.italic };
      index += 1;
      continue;
    }
    if (code === UNDERLINE) {
      flush();
      state = { ...state, underline: !state.underline };
      index += 1;
      continue;
    }
    if (code === STRIKE) {
      flush();
      state = { ...state, strikethrough: !state.strikethrough };
      index += 1;
      continue;
    }
    if (code === MONOSPACE) {
      flush();
      state = { ...state, monospace: !state.monospace };
      index += 1;
      continue;
    }
    if (code === REVERSE) {
      flush();
      state = { ...state, reverse: !state.reverse };
      index += 1;
      continue;
    }
    if (code === RESET) {
      flush();
      state = { ...INITIAL };
      index += 1;
      continue;
    }
    if (code === COLOR) {
      flush();
      index += 1;
      // One or two digits, then optionally `,` and one or two more.
      let fg = '';
      while (fg.length < 2 && index < body.length && isDigit(body.charCodeAt(index))) {
        fg += body[index];
        index += 1;
      }
      let bg = '';
      if (index < body.length && body[index] === ',' && isDigit(body.charCodeAt(index + 1) ?? -1)) {
        index += 1;
        while (bg.length < 2 && index < body.length && isDigit(body.charCodeAt(index))) {
          bg += body[index];
          index += 1;
        }
      }
      if (fg === '') {
        // `\x03` with no digits: both colours back to default.
        state = { ...state, fg: undefined, bg: undefined };
      } else {
        state = {
          ...state,
          fg: paletteColor(fg),
          bg: bg === '' ? undefined : paletteColor(bg),
        };
      }
      continue;
    }
    if (code === HEX_COLOR) {
      flush();
      index += 1;
      let fg = '';
      while (fg.length < 6 && index < body.length && isHex(body.charCodeAt(index))) {
        fg += body[index];
        index += 1;
      }
      let bg = '';
      if (index < body.length && body[index] === ',' && isHex(body.charCodeAt(index + 1) ?? -1)) {
        index += 1;
        while (bg.length < 6 && index < body.length && isHex(body.charCodeAt(index))) {
          bg += body[index];
          index += 1;
        }
      }
      // A partial hex is not a colour: the spec says so, and a truncated
      // `\x04ff` painting red would be this parser's invention.
      const complete = (value: string) => (value.length === 6 ? `#${value.toLowerCase()}` : undefined);
      if (fg === '') {
        state = { ...state, fg: undefined, bg: undefined };
      } else {
        state = { ...state, fg: complete(fg), bg: complete(bg) };
      }
      continue;
    }

    buffer += body[index];
    index += 1;
  }

  flush();
  return runs;
}

/** The same body with every code removed — what the clipboard and the digest want. */
export function mircPlainText(body: string): string {
  return parseMirc(body)
    .map((run) => run.text)
    .join('');
}

/**
 * The runs with every attribute cleared.
 *
 * Not a second stripper: the control bytes are removed by {@link parseMirc}, the
 * one parser the styled render and the plain text both go through — this only
 * drops what it decoded. The run boundaries survive on purpose, so a colour code
 * that splits a link keeps splitting it exactly as before.
 */
export function mircPlainRuns(body: string): MircRun[] {
  return parseMirc(body).map(({ text }) => ({
    text,
    bold: false,
    italic: false,
    underline: false,
    strikethrough: false,
    monospace: false,
    reverse: false,
  }));
}

/** Whether a body carries any code at all — cheap enough to ask per row. */
export function hasMircCodes(body: string): boolean {
  for (let index = 0; index < body.length; index += 1) {
    const code = body.charCodeAt(index);
    if (code < 0x20) return true;
  }
  return false;
}
