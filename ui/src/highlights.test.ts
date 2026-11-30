import { describe, expect, it } from 'vitest';
import { answerOf } from './highlights';

describe('a watchlist reply', () => {
  it('carries the whole list, in the order the server keeps it', () => {
    expect(answerOf({ status: 'ok', response: { patterns: ['grappa', 'caffè'] } })).toEqual({
      kind: 'patterns',
      patterns: ['grappa', 'caffè'],
    });
  });

  it('ignores an entry it cannot draw instead of losing the list', () => {
    // The wire is additive-only: one bad element is one row missing, not a list
    // that fails to arrive.
    expect(answerOf({ status: 'ok', response: { patterns: ['ok', 7, null] } })).toEqual({
      kind: 'patterns',
      patterns: ['ok'],
    });
  });

  it('reads an answer without patterns as the empty list', () => {
    expect(answerOf({ status: 'ok', response: {} })).toEqual({ kind: 'patterns', patterns: [] });
  });

  it('keeps the server’s own refusal token', () => {
    expect(answerOf({ status: 'error', response: { error: 'not_found' } })).toEqual({
      kind: 'refused',
      reason: 'not_found',
    });
  });

  it('falls back to a reason when the refusal names none', () => {
    expect(answerOf({ status: 'error', response: {} })).toEqual({
      kind: 'refused',
      reason: 'unknown_event',
    });
  });

  it('answers nothing for a payload that is not a reply', () => {
    expect(answerOf(null)).toBeNull();
    expect(answerOf('ok')).toBeNull();
    expect(answerOf({ status: 'weird', response: {} })).toBeNull();
  });
});
