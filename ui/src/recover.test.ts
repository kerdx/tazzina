import { describe, expect, it } from 'vitest';
import { progressLine, reasonLine, resultLine } from './recover';

describe('a recover progress row', () => {
  it('names the step and says it is in flight', () => {
    expect(
      progressLine({ kind: 'recover_progress', network: 'azzurra', step: 'identify', status: 'running', reason: null }),
    ).toBe('recupero identità · identificazione: in corso');
  });

  it('reads each step the server can walk', () => {
    const steps: [string, string][] = [
      ['identify', 'identificazione'],
      ['register', 'registrazione'],
      ['nick', 'ripresa del nick'],
      ['recover', 'richiesta a Services'],
      ['release', 'rilascio del nick'],
    ];
    for (const [step, label] of steps) {
      expect(
        progressLine({ kind: 'recover_progress', network: 'azzurra', step, status: 'ok', reason: null }),
      ).toBe(`recupero identità · ${label}: fatto`);
    }
  });

  it('carries the reason a step failed, in words', () => {
    expect(
      progressLine({
        kind: 'recover_progress',
        network: 'azzurra',
        step: 'recover',
        status: 'failed',
        reason: 'wrong_password',
      }),
    ).toBe('recupero identità · richiesta a Services: fallito — password di Services sbagliata');
  });

  it('prints a reason it does not know as the token itself', () => {
    // The wire is additive-only: a new reason is data, and «failed» alone would
    // throw away the one thing the server said.
    expect(reasonLine('something_new')).toBe('something_new');
    expect(reasonLine(null)).toBeNull();
    expect(reasonLine(undefined)).toBeNull();
    expect(
      progressLine({
        kind: 'recover_progress',
        network: 'azzurra',
        step: 'nick',
        status: 'failed',
        reason: 'something_new',
      }),
    ).toBe('recupero identità · ripresa del nick: fallito — something_new');
  });

  it('draws nothing for a step or a status this build does not know', () => {
    expect(
      progressLine({ kind: 'recover_progress', network: 'azzurra', step: 'teleport', status: 'ok' }),
    ).toBeNull();
    expect(
      progressLine({ kind: 'recover_progress', network: 'azzurra', step: 'identify', status: 'half' }),
    ).toBeNull();
    expect(progressLine(null)).toBeNull();
    // A different kind is not this module's business.
    expect(progressLine({ kind: 'recover_result', outcome: 'succeeded' })).toBeNull();
  });
});

describe('a recover result row', () => {
  it('says the identity came back', () => {
    expect(resultLine({ kind: 'recover_result', network: 'azzurra', outcome: 'succeeded', reason: null })).toBe(
      'identità recuperata: il nick è di nuovo tuo',
    );
  });

  it('says why it did not', () => {
    expect(
      resultLine({
        kind: 'recover_result',
        network: 'azzurra',
        outcome: 'failed',
        reason: 'nick_unavailable',
      }),
    ).toBe('recupero fallito — il nick non si è liberato');
  });

  it('keeps a bare failure as a failure rather than inventing a cause', () => {
    expect(
      resultLine({ kind: 'recover_result', network: 'azzurra', outcome: 'failed', reason: null }),
    ).toBe('recupero fallito');
  });

  it('draws nothing for an outcome this build does not know', () => {
    expect(resultLine({ kind: 'recover_result', network: 'azzurra', outcome: 'maybe' })).toBeNull();
    expect(resultLine(null)).toBeNull();
  });
});
