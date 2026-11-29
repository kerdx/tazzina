import { afterEach, describe, expect, it } from 'vitest';
import { blamesAddress, explain, hostOf } from './doorError';
import { setLocale, translateFor } from './i18n';

afterEach(() => setLocale('it'));

const dns =
  'error sending request for url (https://grappa.kerd.dedyn.io/api/config): ' +
  'client error (Connect): dns error: failed to lookup address information: ' +
  'No address associated with hostname';

describe('hostOf', () => {
  it('reads the host out of what a reader types', () => {
    expect(hostOf('https://grappa.kerd.dedyn.io')).toBe('grappa.kerd.dedyn.io');
    expect(hostOf('http://127.0.0.1:4000/')).toBe('127.0.0.1:4000');
    expect(hostOf('  grappa.example.org  ')).toBe('grappa.example.org');
    expect(hostOf('http://box.lan:4000/api')).toBe('box.lan:4000');
  });
});

describe('explain', () => {
  it('names the host when the name does not resolve', () => {
    const text = explain(new Error(dns), 'https://grappa.kerd.dedyn.io');
    expect(text).toBe(
      translateFor('it', 'door.errorDns', { host: 'grappa.kerd.dedyn.io', text: dns }),
    );
    expect(text).toContain('grappa.kerd.dedyn.io');
    // Renewing a dynamic record is not switching a box on: two sentences.
    expect(text).not.toBe(
      translateFor('it', 'door.errorUnreachable', { host: 'grappa.kerd.dedyn.io', text: dns }),
    );
  });

  it('names the host when the request goes nowhere', () => {
    const text = explain(
      new Error('error sending request for url (http://10.0.0.2:4000/api/config)'),
      'http://10.0.0.2:4000',
    );
    expect(text).toContain('10.0.0.2:4000');
  });

  it('still tells a refusal from a transport failure', () => {
    expect(explain(new Error('http 401'), 'http://box:4000')).toBe(
      translateFor('it', 'door.errorRejected', { text: 'http 401' }),
    );
    expect(explain(new Error('403 client_token_scope'), 'http://box:4000')).toBe(
      translateFor('it', 'door.errorScope', { text: '403 client_token_scope' }),
    );
  });

  it('leaves an unrecognised failure alone rather than dressing it up', () => {
    expect(explain(new Error('invalid address: relative URL'), 'box')).toBe(
      'invalid address: relative URL',
    );
  });

  it('speaks the language the reader chose', () => {
    setLocale('en');
    expect(explain(new Error(dns), 'https://grappa.kerd.dedyn.io')).toBe(
      translateFor('en', 'door.errorDns', { host: 'grappa.kerd.dedyn.io', text: dns }),
    );
  });
});

describe('blamesAddress', () => {
  it('blames the address only when the address is what failed', () => {
    expect(blamesAddress(new Error(dns))).toBe(true);
    expect(
      blamesAddress(new Error('error sending request for url (http://10.0.0.2:4000/api/config)')),
    ).toBe(true);
    // A refused credential with a good address must not redden the field above.
    expect(blamesAddress(new Error('http 401'))).toBe(false);
    expect(blamesAddress(new Error('403 client_token_scope'))).toBe(false);
    expect(blamesAddress(new Error('invalid address: relative URL'))).toBe(false);
  });
});
