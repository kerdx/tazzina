//! The mIRC control codes, and what they mean.
//!
//! IRC has no markup spec: mIRC's control characters are what every client and most
//! ircds understand, and they **do** arrive in bodies (`\x02` bold, `\x03` colours).
//! This is the same set the UI carried in TypeScript, moved here because the fold and
//! the CLI both need it and neither should have a second copy:
//!
//! - `\x02` bold, `\x1d` italic, `\x1f` underline, `\x1e` strike, `\x11` monospace,
//!   `\x16` reverse, `\x0f` reset everything — each a **toggle**;
//! - `\x03[fg[,bg]]` a palette colour: one or two digits, `99` meaning default, and no
//!   digits at all meaning «both back to default»;
//! - `\x04[rrggbb[,rrggbb]]` the same for literal hex, `\x04` alone resetting, and a
//!   **partial** hex not being a colour at all;
//! - `\x01` (CTCP) is **not** a formatting character and is left as text.
//!
//! Colour resolution happens here, not in the renderer: a run carries an
//! already-resolved `#rrggbb`, so the drawing layer never learns the palette.

use serde::Serialize;

/// The 99 mIRC colours, indexed by code. `99` is «default» and has no entry.
pub const PALETTE: [&str; 99] = [
    // 0-15: the classic mIRC defaults.
    "#ffffff", "#000000", "#00007f", "#009300", "#ff0000", "#7f0000", "#9c009c", "#fc7f00",
    "#ffff00", "#00fc00", "#009393", "#00ffff", "#0000fc", "#ff00ff", "#7f7f7f", "#d2d2d2",
    // 16-98: the extended palette of the modern IRC formatting spec.
    "#470000", "#472100", "#474700", "#324700", "#004700", "#00472c", "#004747", "#002747",
    "#000047", "#2e0047", "#470047", "#47002a", "#740000", "#743a00", "#747400", "#517400",
    "#007400", "#007449", "#007474", "#004074", "#000074", "#4b0074", "#740074", "#740045",
    "#b50000", "#b56300", "#b5b500", "#7db500", "#00b500", "#00b571", "#00b5b5", "#0063b5",
    "#0000b5", "#7500b5", "#b500b5", "#b5006b", "#ff0000", "#ff8c00", "#ffff00", "#b2ff00",
    "#00ff00", "#00ffa0", "#00ffff", "#008cff", "#0000ff", "#a500ff", "#ff00ff", "#ff0098",
    "#ff5959", "#ffb459", "#ffff71", "#cfff60", "#6fff6f", "#65ffc9", "#6dffff", "#59b4ff",
    "#5959ff", "#c459ff", "#ff66ff", "#ff59bc", "#ff9c9c", "#ffd39c", "#ffff9c", "#e2ff9c",
    "#9cff9c", "#9cffdb", "#9cffff", "#9cd3ff", "#9c9cff", "#dc9cff", "#ff9cff", "#ff94d3",
    "#000000", "#131313", "#282828", "#363636", "#4d4d4d", "#656565", "#818181", "#9f9f9f",
    "#bcbcbc", "#e2e2e2", "#ffffff",
];

/// One stretch of text with the attribute state that applies to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Run {
    pub text: String,
    pub bold: bool,
    pub italic: bool,
    pub underline: bool,
    pub strikethrough: bool,
    pub monospace: bool,
    pub reverse: bool,
    /// A resolved `#rrggbb`, or `None` for the reader's own ink/paper.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fg: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
}

impl Run {
    fn bare(text: String, state: &State) -> Run {
        Run {
            text,
            bold: state.bold,
            italic: state.italic,
            underline: state.underline,
            strikethrough: state.strikethrough,
            monospace: state.monospace,
            reverse: state.reverse,
            fg: state.fg.clone(),
            bg: state.bg.clone(),
        }
    }
}

#[derive(Debug, Clone, Default)]
struct State {
    bold: bool,
    italic: bool,
    underline: bool,
    strikethrough: bool,
    monospace: bool,
    reverse: bool,
    fg: Option<String>,
    bg: Option<String>,
}

const BOLD: char = '\u{2}';
const COLOR: char = '\u{3}';
const HEX_COLOR: char = '\u{4}';
const RESET: char = '\u{f}';
const MONOSPACE: char = '\u{11}';
const REVERSE: char = '\u{16}';
const ITALIC: char = '\u{1d}';
const STRIKE: char = '\u{1e}';
const UNDERLINE: char = '\u{1f}';

/// A palette code → its colour. `99` (default) and anything unknown → nothing.
fn palette(digits: &str) -> Option<String> {
    let index: usize = digits.parse().ok()?;
    PALETTE.get(index).map(|colour| colour.to_string())
}

/// The body as runs.
///
/// Empty text never becomes a run: a colour code at the end of a line must not paint an
/// empty span.
pub fn parse(body: &str) -> Vec<Run> {
    let chars: Vec<char> = body.chars().collect();
    let mut runs = Vec::new();
    let mut state = State::default();
    let mut buffer = String::new();
    let mut index = 0;

    fn flush(runs: &mut Vec<Run>, buffer: &mut String, state: &State) {
        if buffer.is_empty() {
            return;
        }
        runs.push(Run::bare(std::mem::take(buffer), state));
    }

    while index < chars.len() {
        let code = chars[index];
        match code {
            BOLD => {
                flush(&mut runs, &mut buffer, &state);
                state.bold = !state.bold;
                index += 1;
            }
            ITALIC => {
                flush(&mut runs, &mut buffer, &state);
                state.italic = !state.italic;
                index += 1;
            }
            UNDERLINE => {
                flush(&mut runs, &mut buffer, &state);
                state.underline = !state.underline;
                index += 1;
            }
            STRIKE => {
                flush(&mut runs, &mut buffer, &state);
                state.strikethrough = !state.strikethrough;
                index += 1;
            }
            MONOSPACE => {
                flush(&mut runs, &mut buffer, &state);
                state.monospace = !state.monospace;
                index += 1;
            }
            REVERSE => {
                flush(&mut runs, &mut buffer, &state);
                state.reverse = !state.reverse;
                index += 1;
            }
            RESET => {
                flush(&mut runs, &mut buffer, &state);
                state = State::default();
                index += 1;
            }
            COLOR => {
                flush(&mut runs, &mut buffer, &state);
                index += 1;
                // One or two digits, then optionally `,` and one or two more.
                let mut fg = String::new();
                while fg.chars().count() < 2 && index < chars.len() && chars[index].is_ascii_digit()
                {
                    fg.push(chars[index]);
                    index += 1;
                }
                let mut bg = String::new();
                if index < chars.len()
                    && chars[index] == ','
                    && chars.get(index + 1).is_some_and(char::is_ascii_digit)
                {
                    index += 1;
                    while bg.chars().count() < 2
                        && index < chars.len()
                        && chars[index].is_ascii_digit()
                    {
                        bg.push(chars[index]);
                        index += 1;
                    }
                }
                if fg.is_empty() && bg.is_empty() {
                    // `\x03` on its own: both colours back to default. The `,<bg>` form is
                    // a different instruction — «default ink, this background» — and reading
                    // it as a reset painted a peer's red box on the reader's own paper.
                    state.fg = None;
                    state.bg = None;
                } else {
                    state.fg = palette(&fg);
                    state.bg = if bg.is_empty() { None } else { palette(&bg) };
                }
            }
            HEX_COLOR => {
                flush(&mut runs, &mut buffer, &state);
                index += 1;
                let mut fg = String::new();
                while fg.chars().count() < 6 && index < chars.len() && chars[index].is_ascii_hexdigit()
                {
                    fg.push(chars[index]);
                    index += 1;
                }
                let mut bg = String::new();
                if index < chars.len()
                    && chars[index] == ','
                    && chars.get(index + 1).is_some_and(char::is_ascii_hexdigit)
                {
                    index += 1;
                    while bg.chars().count() < 6
                        && index < chars.len()
                        && chars[index].is_ascii_hexdigit()
                    {
                        bg.push(chars[index]);
                        index += 1;
                    }
                }
                // A partial hex is not a colour: a truncated `\x04ff` painting red would
                // be this parser's invention.
                let complete = |value: &str| {
                    (value.chars().count() == 6).then(|| format!("#{}", value.to_ascii_lowercase()))
                };
                if fg.is_empty() && bg.is_empty() {
                    // As above: `\x04` alone resets, `\x04,<bg>` only paints the ground.
                    state.fg = None;
                    state.bg = None;
                } else {
                    state.fg = complete(&fg);
                    state.bg = complete(&bg);
                }
            }
            other => {
                buffer.push(other);
                index += 1;
            }
        }
    }

    flush(&mut runs, &mut buffer, &state);
    runs
}

/// The same body with every code removed — what the clipboard and the digest want.
pub fn plain(body: &str) -> String {
    parse(body).into_iter().map(|run| run.text).collect()
}

/// Whether a body carries any code at all — cheap enough to ask per row.
pub fn has_codes(body: &str) -> bool {
    body.chars().any(|code| (code as u32) < 0x20)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_body_is_one_run_with_nothing_set() {
        let runs = parse("ciao come va");
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0].text, "ciao come va");
        assert!(!runs[0].bold);
        assert_eq!(runs[0].fg, None);
    }

    #[test]
    fn bold_is_a_toggle_and_the_code_never_reaches_the_text() {
        let runs = parse("a\u{2}b\u{2}c");
        assert_eq!(
            runs.iter().map(|run| run.text.as_str()).collect::<Vec<_>>(),
            ["a", "b", "c"]
        );
        assert_eq!(
            runs.iter().map(|run| run.bold).collect::<Vec<_>>(),
            [false, true, false]
        );
    }

    #[test]
    fn a_palette_colour_resolves_here_and_99_means_default() {
        let runs = parse("\u{3}4rosso");
        assert_eq!(runs[0].fg.as_deref(), Some("#ff0000"));
        assert_eq!(runs[0].text, "rosso");

        // `99` is «default», which is the absence of a colour and not a colour.
        let runs = parse("\u{3}99grigio");
        assert_eq!(runs[0].fg, None);
        assert_eq!(runs[0].text, "grigio");

        // And `\x03` with no digits at all puts both back to default.
        let runs = parse("\u{3}4rosso\u{3}nudo");
        assert_eq!(runs[1].fg, None);
        assert_eq!(runs[1].text, "nudo");
    }

    #[test]
    fn a_foreground_and_a_background_are_two_separate_answers() {
        let runs = parse("\u{3}1,4bianco su rosso");
        assert_eq!(runs[0].fg.as_deref(), Some("#000000"));
        assert_eq!(runs[0].bg.as_deref(), Some("#ff0000"));
        // One digit is a colour; a stray comma is text.
        let runs = parse("\u{3}1,xx");
        assert_eq!(runs[0].fg.as_deref(), Some("#000000"));
        assert_eq!(runs[0].bg, None);
        assert_eq!(runs[0].text, ",xx");
    }

    /// `\x03,<bg>` is «default ink, this background», not a reset: the code parses a
    /// ground and used to throw it away, painting a peer's red box on the reader's paper.
    #[test]
    fn a_background_with_no_foreground_paints_the_ground_and_nothing_else() {
        let runs = parse("\u{3},4rosso");
        assert_eq!(runs[0].fg, None);
        assert_eq!(runs[0].bg.as_deref(), Some("#ff0000"));
        assert_eq!(runs[0].text, "rosso");

        let runs = parse("\u{3}rosso");
        assert_eq!(runs[0].fg, None);
        assert_eq!(runs[0].bg, None);
        assert_eq!(runs[0].text, "rosso");
    }

    #[test]
    fn a_hex_colour_needs_all_six_digits() {
        let runs = parse("\u{4}1a2b3cacceso");
        assert_eq!(runs[0].fg.as_deref(), Some("#1a2b3c"));
        assert_eq!(runs[0].text, "acceso");

        // A truncated hex is not a colour: painting `\x04ff7` red would be invention.
        // The digits it does take are consumed as part of the code and dropped, which is
        // what the reference client does too — the text after them is untouched.
        let runs = parse("\u{4}ff7zz");
        assert_eq!(runs[0].fg, None);
        assert_eq!(runs[0].text, "zz");
    }

    #[test]
    fn reset_clears_every_attribute_at_once() {
        let runs = parse("\u{2}\u{1d}grassetto e corsivo\u{f}nudo");
        assert!(runs[0].bold && runs[0].italic);
        assert!(!runs[1].bold && !runs[1].italic);
        assert_eq!(runs[1].text, "nudo");
    }

    #[test]
    fn ctcp_is_text_and_not_formatting() {
        // `\x01` marks a CTCP payload; the scrollback keeps it verbatim, so a stripper
        // that ate it would change what a reader can quote.
        let runs = parse("\u{1}VERSION\u{1}");
        assert_eq!(plain("\u{1}VERSION\u{1}"), "\u{1}VERSION\u{1}");
        assert_eq!(runs.len(), 1);
    }

    #[test]
    fn a_code_at_the_end_of_a_line_paints_nothing() {
        // An empty run would draw an empty span, and a colour just before the end of a
        // line is not a thing anybody wrote.
        assert_eq!(parse("ciao\u{2}").len(), 1);
        assert_eq!(parse("\u{3}4").len(), 0);
    }

    #[test]
    fn the_plain_text_keeps_multi_byte_characters_whole() {
        // The parser walks `char`s, not bytes: a body of emoji must not be cut in the
        // middle of a code point.
        assert_eq!(plain("\u{2}caffè ☕\u{2}"), "caffè ☕");
        assert!(has_codes("\u{2}ciao"));
        assert!(!has_codes("caffè ☕"));
    }
}
