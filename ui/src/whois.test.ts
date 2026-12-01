import { describe, expect, it } from 'vitest';
import { factsOf, hostKey, whoisSummary } from './whois';
import type { WhoisFacts } from './whois';

/**
 * What is left in the webview: the sentence of a card that is never opened, and
 * the key the `hosts` map is stored under. The facts behind both are
 * `numerics::whois_facts`, tested in the crate.
 */
const facts = (over: Partial<WhoisFacts> = {}): WhoisFacts => ({
  host: 'real.example',
  identity: 'alice!~alice@real.example',
  realname: 'Alice',
  server: 'irc.example.org',
  idle: null,
  away: null,
  channels: ['#a', '#b'],
  isOperator: false,
  isRegistered: false,
  usingSsl: false,
  hasFields: true,
  ...over,
});

describe('whoisSummary', () => {
  it('summarises in one line, with the channels it knows', () => {
    const line = whoisSummary('alice', { facts: facts() });
    expect(line).toContain('alice!~alice@real.example');
    expect(line).toContain('(Alice)');
    expect(line).toContain('su irc.example.org');
    expect(line).toContain('#a #b');
  });

  it('says an absent person instead of drawing an empty card', () => {
    // bahamut answers 401 + 318 for a nick nobody holds: every field null.
    expect(whoisSummary('ghost', { facts: facts({ hasFields: false, host: null, realname: null, server: null, channels: [] }) })).toContain(
      'ghost',
    );
    // And a bundle the session never read is the same answer, not a guess.
    expect(factsOf({ host: 'vhost.example' }).hasFields).toBe(false);
    expect(whoisSummary('ghost', {})).toContain('ghost');
  });
});

describe('hostKey', () => {
  it('keys a host by network and nick, case-insensitively', () => {
    expect(hostKey('azzurra', 'Alice')).toBe('azzurra/alice');
    expect(hostKey('azzurra', 'alice')).toBe(hostKey('libera', 'alice').replace('libera', 'azzurra'));
  });
});
