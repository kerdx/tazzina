import { describe, expect, it } from 'vitest';
import { factsOf, sizeOf, spanOf } from './serverFacts';

/**
 * What is left in the webview: the two formatters, which are copy, and the read
 * that takes the session's `facts` off the answer. The narrowing of the operator
 * block is `tazzina_core::digest::facts_of`, tested in the crate.
 */
describe('factsOf', () => {
  it('takes the reading the session wrote on the answer', () => {
    const facts = factsOf({
      http_host_aliases: ['localhost:4000'],
      facts: {
        autoAwayDefault: 600,
        upload: {
          image: 10485760,
          document: 10485760,
          audio: 26214400,
          video: 52428800,
          videoSeconds: 120,
          global: 10737418240,
          perUser: 1073741824,
        },
        hosts: ['localhost:4000'],
      },
    });
    expect(facts.autoAwayDefault).toBe(600);
    expect(facts.hosts).toEqual(['localhost:4000']);
    expect(facts.upload?.videoSeconds).toBe(120);
  });

  it('answers an empty block for an answer nothing read', () => {
    const empty = { autoAwayDefault: null, upload: null, hosts: [] };
    // The raw wire block is not a reading, and it is not read a second time here.
    for (const value of [null, undefined, 12, 'x', [], { http_host_aliases: ['x'] }]) {
      expect(factsOf(value)).toEqual(empty);
    }
  });
});

describe('sizeOf', () => {
  it('says the decimal ladder in whole numbers', () => {
    expect(sizeOf(0)).toBe('0 B');
    expect(sizeOf(512)).toBe('512 B');
    expect(sizeOf(1000)).toBe('1 kB');
    expect(sizeOf(10485760)).toBe('10 MB');
    expect(sizeOf(1073741824)).toBe('1 GB');
    expect(sizeOf(26214400)).toBe('26 MB');
  });

  it('says nothing rather than a made-up number', () => {
    expect(sizeOf(-1)).toBe('');
    expect(sizeOf(Number.NaN)).toBe('');
  });
});

describe('spanOf', () => {
  it('weights a ceiling in seconds against a file', () => {
    expect(spanOf(45)).toBe('45 s');
    expect(spanOf(120)).toBe('2 min');
    expect(spanOf(90)).toBe('1 min 30 s');
    expect(spanOf(3600)).toBe('1 h');
    expect(spanOf(5400)).toBe('1 h 30 min');
  });

  it('says nothing rather than a negative time', () => {
    expect(spanOf(-5)).toBe('');
    expect(spanOf(Number.NaN)).toBe('');
  });
});
