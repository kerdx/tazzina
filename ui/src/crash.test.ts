import { describe, expect, it } from 'vitest';
import { crashReport } from './crash';

const at = new Date('2026-11-30T15:04:05.000Z');

describe('the breadcrumb a crash leaves', () => {
  it('says when, what, and where', () => {
    const error = new Error('cannot read properties of undefined');
    error.name = 'TypeError';
    const report = crashReport(error, 'at ChatPane\nat Chat', at);
    expect(report.startsWith('2026-11-30T15:04:05.000Z TypeError: cannot read')).toBe(true);
    expect(report).toContain('at Chat');
    expect(report).toContain('at ChatPane');
  });

  it('keeps a thrown non-Error readable, because not everything is an Error', () => {
    expect(crashReport('boom', null, at)).toBe('2026-11-30T15:04:05.000Z boom');
  });

  it('is one line block, not a file: a stack longer than the cap is cut', () => {
    const error = new Error('x'.repeat(5000));
    expect(crashReport(error, null, at).length).toBe(2000);
  });

  it('does not invent a component stack that was not there', () => {
    const error = new Error('niente stack');
    error.stack = undefined;
    expect(crashReport(error, undefined, at)).toBe('2026-11-30T15:04:05.000Z Error: niente stack');
  });
});
