import { describe, expect, it } from 'vitest';
import { answerOf, askLine, hostMask } from './userhost';

describe('one ask about a nick’s host', () => {
  it('is a control line with the id, the nick and the caller’s own ref', () => {
    expect(JSON.parse(askLine(7, 'Ann', 'uh-0'))).toEqual({
      type: 'userhost',
      network_id: 7,
      nick: 'Ann',
      ref: 'uh-0',
    });
  });

  it('reads the two halves out of an ok reply', () => {
    expect(answerOf({ status: 'ok', response: { user: '~ann', host: 'host.example' } })).toEqual({
      kind: 'host',
      user: '~ann',
      host: 'host.example',
    });
  });

  it('keeps `not_cached` as the refusal it is, rather than an empty host', () => {
    // The cache is filled from JOIN prefixes and 311/352: a miss is a fact about
    // what the session has seen, and the honest answer is «whois first».
    expect(answerOf({ status: 'error', response: { error: 'not_cached' } })).toEqual({
      kind: 'refused',
      reason: 'not_cached',
    });
    expect(answerOf({ status: 'error', response: { error: 'invalid_nick' } })).toEqual({
      kind: 'refused',
      reason: 'invalid_nick',
    });
  });

  it('treats half an answer as a refusal, because the mask from it bans everything', () => {
    expect(answerOf({ status: 'ok', response: { user: '~ann' } })).toEqual({
      kind: 'refused',
      reason: 'invalid_payload',
    });
    expect(answerOf({ status: 'ok', response: { host: 'host.example' } })).toEqual({
      kind: 'refused',
      reason: 'invalid_payload',
    });
  });

  it('says nothing at all about a frame that is not a reply', () => {
    expect(answerOf(null)).toBeNull();
    expect(answerOf({ status: 'whatever' })).toBeNull();
  });

  it('builds the machine mask, not the nick mask', () => {
    expect(hostMask('host.example')).toBe('*!*@host.example');
  });
});
