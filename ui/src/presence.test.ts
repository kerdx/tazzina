import { describe, expect, it } from 'vitest';
import { closingLine, visibilityLine } from './presence';

/**
 * The two lines a page sends about itself. Their whole value is their shape:
 * `visibility` names no network and one boolean (a string there is the server's
 * `invalid_payload`), `client_closing` carries an empty payload because the
 * server reads nothing out of it.
 */
describe('visibilityLine', () => {
  it('says both states, with no network in the envelope', () => {
    expect(JSON.parse(visibilityLine(true))).toEqual({
      type: 'verb',
      event: 'visibility',
      payload: { visible: true },
    });
    expect(JSON.parse(visibilityLine(false))).toEqual({
      type: 'verb',
      event: 'visibility',
      payload: { visible: false },
    });
  });

  it('sends a boolean and not a word', () => {
    // `grappa_channel.ex` answers `invalid_payload` for anything but a boolean,
    // so a `"true"` here would be a line the server refuses on purpose.
    const payload = JSON.parse(visibilityLine(true)).payload as { visible: unknown };
    expect(typeof payload.visible).toBe('boolean');
  });
});

describe('closingLine', () => {
  it('says the tab is going, and nothing else', () => {
    expect(JSON.parse(closingLine())).toEqual({
      type: 'verb',
      event: 'client_closing',
      payload: {},
    });
  });
});
