import { describe, expect, it } from 'vitest';
import { FLOORS, missingAt, speaks } from './protocol';

describe('FLOORS', () => {
  it('are the same numbers as the CLI checks, because the two must not disagree', () => {
    // `crates/tazzina-core/src/proto.rs::FEATURES`. A floor that moved on one
    // side only would leave the CLI saying «fine» about a server the shell has
    // already decided to gate.
    expect(FLOORS).toEqual({ presenceMuting: 7, dccOffers: 19, dmWith: 36, e2e: 63 });
  });
});

describe('speaks', () => {
  it('compares the protocol, never the release string', () => {
    expect(speaks(68, FLOORS.dccOffers)).toBe(true);
    expect(speaks(19, FLOORS.dccOffers)).toBe(true);
    expect(speaks(18, FLOORS.dccOffers)).toBe(false);
  });

  it('treats an unknown protocol as new enough', () => {
    // A probe that has not answered, or a shell that could not ask: hiding every
    // gated surface until it does would flicker, and «unknown» is not «old».
    expect(speaks(null, FLOORS.e2e)).toBe(true);
    expect(speaks(Number.NaN, FLOORS.e2e)).toBe(true);
  });
});

describe('missingAt', () => {
  it('is empty on a current server', () => {
    expect(missingAt(68)).toEqual([]);
  });

  it('names what an old one cannot do, in declaration order', () => {
    expect(missingAt(10)).toEqual(['dccOffers', 'dmWith', 'e2e']);
    expect(missingAt(7)).toEqual(['dccOffers', 'dmWith', 'e2e']);
  });

  it('says nothing while the protocol is unknown', () => {
    expect(missingAt(null)).toEqual([]);
  });
});
