import { describe, expect, it } from 'vitest';
import { rowText, rowsText } from './messageMenu';
import type { Message } from './types';

const row = (body: string, author = 'pippo', extra: Partial<Message> = {}): Message => ({
  id: '1',
  windowId: 'azzurra/#tazzina',
  author,
  time: '12:00',
  body,
  ...extra,
});

describe('rowText', () => {
  it('copies the line as a reader would paste it', () => {
    expect(rowText(row('ciao mondo'))).toBe('pippo: ciao mondo');
    // The trimmed body: the clipboard is not the place for the scrollback's
    // leading spaces.
    expect(rowText(row('  ciao  '))).toBe('pippo: ciao');
  });

  it('names the attachment when there are no words', () => {
    expect(
      rowText(row('', 'pippo', { attachment: { name: 'foto.png', kind: 'image', meta: '120 KB' } })),
    ).toBe('pippo: foto.png');
  });

  it('copies the words, not the control bytes', () => {
    // The codes are resolved in the fold (`crates/tazzina-core/src/mirc.rs`, where
    // `plain` has nine tests): the row arrives with both, and the clipboard takes
    // the one without them. What somebody's client sent stays on the wire.
    const sent = '\x02forte\x02 e \x034rosso';
    expect(rowText(row(sent, 'pippo', { plain: 'forte e rosso' }))).toBe('pippo: forte e rosso');
    // A locally composed row has no runs and no plain text: nothing to strip,
    // because it is this client's own sentence.
    expect(rowText(row('ciao'))).toBe('pippo: ciao');
  });

  it('leaves a system row unattributed, and an empty row empty', () => {
    // The client wrote it: there is nobody to attribute it to.
    expect(rowText(row('pippo è entrato', '', { kind: 'system' }))).toBe('pippo è entrato');
    expect(rowText(row('   '))).toBe('');
  });
});

describe('rowsText', () => {
  it('joins the rows that say something, oldest first, one per line', () => {
    expect(rowsText([row('uno'), row(''), row('due', 'pluto')])).toBe('pippo: uno\npluto: due');
  });
});
