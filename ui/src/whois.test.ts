import { describe, expect, it } from 'vitest';
import { hostKey, whoisHasFields, whoisHost, whoisIdentity, whoisSummary } from './whois';

const bundle = {
  user: '~alice',
  host: 'vhost.example',
  actually_host: 'real.example',
  realname: 'Alice',
  server: 'irc.example.org',
  channels: ['#a', '#b'],
  is_operator: false,
};

describe('whois', () => {
  it('prefers the real host, because a ban names the machine', () => {
    expect(whoisHost(bundle)).toBe('real.example');
    expect(whoisHost({ host: 'vhost.example' })).toBe('vhost.example');
    expect(whoisHost({})).toBe(null);
  });

  it('builds nick!user@host when it has both halves', () => {
    expect(whoisIdentity('alice', bundle)).toBe('alice!~alice@real.example');
    expect(whoisIdentity('alice', { user: '~alice' })).toBe('alice');
  });

  it('tells an empty answer from a real one', () => {
    // bahamut answers 401 + 318 for a nick nobody holds: every field null.
    expect(whoisHasFields({ user: null, host: null, is_operator: false })).toBe(false);
    expect(whoisHasFields({ host: 'h' })).toBe(true);
    expect(whoisHasFields({ is_operator: true })).toBe(true);
  });

  it('summarises in one line, with the channels it knows', () => {
    const line = whoisSummary('alice', bundle);
    expect(line).toContain('alice!~alice@real.example');
    expect(line).toContain('(Alice)');
    expect(line).toContain('su irc.example.org');
    expect(line).toContain('#a #b');
    expect(whoisSummary('ghost', {})).toContain('ghost');
  });

  it('keys a host by network and nick, case-insensitively', () => {
    expect(hostKey('azzurra', 'Alice')).toBe('azzurra/alice');
    expect(hostKey('azzurra', 'alice')).toBe(hostKey('libera', 'alice').replace('libera', 'azzurra'));
  });
});
