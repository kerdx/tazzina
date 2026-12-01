import { afterEach, describe, expect, it } from 'vitest';
import { blamesAddress, explain, isCredentialRefusal, hostOf } from './doorError';
import { setLocale, translateFor } from './i18n';

afterEach(() => setLocale('it'));

const chain = (host: string, cause: string) =>
  `error sending request for url (https://${host}/api/config): client error (Connect): ${cause}`;

/** The name exists and the resolver answered with nothing: a filter talking. */
const nodata = chain(
  'grappa.example.org',
  'dns error: failed to lookup address information: No address associated with hostname',
);
/** The name is not there at all. */
const nxdomain = chain(
  'grappa.example.org',
  'dns error: failed to lookup address information: Name or service not known',
);
const nowhere = 'error sending request for url (http://10.0.0.2:4000/api/config)';

describe('hostOf', () => {
  it('reads the host out of what a reader types', () => {
    expect(hostOf('https://grappa.kerd.dedyn.io')).toBe('grappa.kerd.dedyn.io');
    expect(hostOf('http://127.0.0.1:4000/')).toBe('127.0.0.1:4000');
    expect(hostOf('  grappa.example.org  ')).toBe('grappa.example.org');
    expect(hostOf('http://box.lan:4000/api')).toBe('box.lan:4000');
  });
});

describe('explain', () => {
  it('blames the resolver, not the name, when the name has no address', () => {
    const { text, detail } = explain(new Error(nodata), 'https://grappa.example.org');
    expect(text).toBe(translateFor('it', 'door.errorNoAddress', { host: 'grappa.example.org' }));
    // The transport's sentence is kept, but as a detail: it is for a bug report.
    expect(detail).toBe(nodata);
    // "renew the dynamic record" would be the wrong advice here: the record is
    // there, something in front of it is dropping the answer.
    expect(text).not.toBe(
      translateFor('it', 'door.errorDns', { host: 'grappa.example.org' }),
    );
  });

  it('names the host when the name does not resolve', () => {
    const { text } = explain(new Error(nxdomain), 'https://grappa.example.org');
    expect(text).toBe(translateFor('it', 'door.errorDns', { host: 'grappa.example.org' }));
    expect(text).toContain('grappa.example.org');
    expect(text).not.toBe(
      translateFor('it', 'door.errorUnreachable', { host: 'grappa.example.org' }),
    );
  });

  it('names the host when the request goes nowhere', () => {
    expect(explain(new Error(nowhere), 'http://10.0.0.2:4000').text).toContain('10.0.0.2:4000');
  });

  it('still tells a refusal from a transport failure', () => {
    expect(explain(new Error('http 401'), 'http://box:4000').text).toBe(
      translateFor('it', 'door.errorRejectedPassword', {}),
    );
    expect(explain(new Error('http 401'), 'http://box:4000', undefined, 'token').text).toBe(
      translateFor('it', 'door.errorRejectedToken', {}),
    );
    expect(explain(new Error('403 client_token_scope'), 'http://box:4000').text).toBe(
      translateFor('it', 'door.errorScope', {}),
    );
    // Measured on grappa: a wrong TOTP code is a 401 invalid_two_factor, and the
    // relay spells it «http 401 `invalid_two_factor` …»: the specific case has
    // to win over the generic 401, or the reader is told their password is wrong.
    expect(explain(new Error('invalid_two_factor'), 'http://box:4000').text).toBe(
      translateFor('it', 'door.errorBadCode', {}),
    );
    expect(
      explain(new Error('http 401 `invalid_two_factor` {"error":"invalid_two_factor"}'), 'http://box:4000')
        .text,
    ).toBe(translateFor('it', 'door.errorBadCode', {}));
  });

  it('never says «token» to a reader who typed a password', () => {
    const password = explain(new Error('http 401'), 'http://box:4000').text;
    expect(password).not.toMatch(/token/i);
  });

  it('tells the two refusals apart for the field that has to take the blame', () => {
    expect(isCredentialRefusal(new Error('http 401'))).toBe(true);
    expect(isCredentialRefusal(new Error('timeout after 8s'))).toBe(false);
  });

  it('speaks Italian at an unrecognised failure instead of quoting the transport', () => {
    // What a truncated answer actually produces inside the card: a sentence from
    // the browser's dictionary, in English, on a screen that speaks Italian.
    const raw = "Failed to execute 'json' on 'Response': Unexpected end of JSON input";
    const { text, detail } = explain(new Error(raw), 'https://box.example.org');
    expect(text).toBe(translateFor('it', 'door.errorUnknown', { host: 'box.example.org' }));
    expect(text).not.toContain('json');
    // The transport's words are kept, but as a detail: for a bug report.
    expect(detail).toBe(raw);
  });

  it('says an address ran out of time instead of dressing the abort up', () => {
    // What an `AbortController` deadline produces: the door's own sentence, not
    // the browser's «The user aborted a request».
    const { text } = explain(new Error('timeout after 8s'), 'http://192.0.2.1:4000');
    expect(text).toBe(
      translateFor('it', 'door.errorTimeout', { host: '192.0.2.1:4000', seconds: 8 }),
    );
    expect(text).not.toContain('abort');
  });

  it('speaks the language the reader chose', () => {
    setLocale('en');
    expect(explain(new Error(nodata), 'https://grappa.example.org').text).toBe(
      translateFor('en', 'door.errorNoAddress', { host: 'grappa.example.org' }),
    );
  });
});

describe('blamesAddress', () => {
  it('blames the address only when the address is what failed', () => {
    expect(blamesAddress(new Error(nodata))).toBe(true);
    expect(blamesAddress(new Error(nxdomain))).toBe(true);
    expect(blamesAddress(new Error(nowhere))).toBe(true);
    // A refused credential with a good address must not redden the field above.
    expect(blamesAddress(new Error('http 401'))).toBe(false);
    expect(blamesAddress(new Error('403 client_token_scope'))).toBe(false);
    expect(blamesAddress(new Error('invalid address: relative URL'))).toBe(false);
  });

  it('blames an address that never answered', () => {
    // A timeout is not a refusal: the field has to take the blame, or the same
    // dead address is submitted again.
    expect(blamesAddress(new Error('timeout after 8s'))).toBe(true);
  });
});
