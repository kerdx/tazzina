import { describe, expect, it } from 'vitest';
import { bundleOf, factsOf, sizeOf, spanOf } from './serverFacts';

/**
 * Both sources of «what the server says about itself», against the payload the
 * local grappa actually answers and pushes. Every field is optional, so the cases
 * that matter are the absences: an absent cap is not a zero, and an absent push is
 * not «the operator declared nothing».
 */
describe('factsOf', () => {
  it('reads the operator block the local grappa answers', () => {
    // Verbatim from `GET /api/server-settings` on grappa 1.7.0 (protocol 68).
    const facts = factsOf({
      http_host_aliases: ['localhost:4000'],
      upload: {
        global_cap_bytes: 10737418240,
        active_host: 'embedded',
        image_per_file_cap_bytes: 10485760,
        video_per_file_cap_bytes: 52428800,
        document_per_file_cap_bytes: 10485760,
        audio_per_file_cap_bytes: 26214400,
        per_user_cap_bytes: 1073741824,
        per_visitor_cap_bytes: 104857600,
        video_max_duration_seconds: 120,
      },
      auto_away: { default_debounce_seconds: 600 },
    });
    expect(facts.autoAwayDefault).toBe(600);
    expect(facts.hosts).toEqual(['localhost:4000']);
    expect(facts.upload).toEqual({
      image: 10485760,
      document: 10485760,
      audio: 26214400,
      video: 52428800,
      videoSeconds: 120,
      global: 10737418240,
      perUser: 1073741824,
    });
  });

  it('keeps an absent cap absent, rather than reading it as zero', () => {
    const facts = factsOf({ upload: { image_per_file_cap_bytes: 0 }, auto_away: {} });
    expect(facts.upload?.image).toBe(0);
    expect(facts.upload?.video).toBeNull();
    expect(facts.upload?.videoSeconds).toBeNull();
    expect(facts.autoAwayDefault).toBeNull();
  });

  it('answers an empty block for anything that is not one', () => {
    for (const value of [null, undefined, 12, 'x', []]) {
      expect(factsOf(value)).toEqual({ autoAwayDefault: null, upload: null, hosts: [] });
    }
  });
});

describe('bundleOf', () => {
  it('reads the hash and the version the server serves', () => {
    expect(bundleOf({ kind: 'bundle_hash', hash: 'mt4l20Fs', version: '1.7.0' })).toEqual({
      hash: 'mt4l20Fs',
      version: '1.7.0',
    });
  });

  it('refuses a frame that names neither', () => {
    expect(bundleOf({ kind: 'bundle_hash' })).toBeNull();
    expect(bundleOf({ kind: 'bundle_hash', hash: '', version: '' })).toBeNull();
    expect(bundleOf(null)).toBeNull();
  });
});

describe('sizeOf', () => {
  it('says the server’s round decimals the way the operator typed them', () => {
    // The ladder is decimal on purpose: `10 485 760` is the server's «10 MB», and
    // printing `10 MiB` would be this shell correcting the server about its own
    // setting.
    expect(sizeOf(10485760)).toBe('10 MB');
    expect(sizeOf(1073741824)).toBe('1 GB');
    expect(sizeOf(26214400)).toBe('26 MB');
    expect(sizeOf(512)).toBe('512 B');
    expect(sizeOf(0)).toBe('0 B');
  });

  it('answers nothing for a number that is not a size', () => {
    expect(sizeOf(-1)).toBe('');
    expect(sizeOf(Number.NaN)).toBe('');
  });
});

describe('spanOf', () => {
  it('turns a ceiling in seconds into something a reader can weigh', () => {
    expect(spanOf(120)).toBe('2 min');
    expect(spanOf(45)).toBe('45 s');
    expect(spanOf(3600)).toBe('1 h');
    expect(spanOf(5400)).toBe('1 h 30 min');
    expect(spanOf(90)).toBe('1 min 30 s');
  });

  it('answers nothing for a span that is not one', () => {
    expect(spanOf(-5)).toBe('');
    expect(spanOf(Number.NaN)).toBe('');
  });
});
