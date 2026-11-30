import { describe, expect, it } from 'vitest';
import { applyLive } from './live';
import type { LiveLine } from './live';

function frame(payload: Record<string, unknown>): LiveLine {
  return { type: 'frame', payload };
}

describe('archive_changed', () => {
  it('names the network and nothing else, because the listing is the answer', () => {
    // `Scrollback.Wire.archive_changed_payload/1`: `{kind, network_slug}`. The
    // event says «this moved», never what it moved to — the pane refetches.
    const applied = applyLive(frame({ kind: 'archive_changed', network_slug: 'azzurra' }), [], 'kerd');
    expect(applied.archiveChanged).toEqual({ slug: 'azzurra', target: null });
    expect(applied.changed).toBe(false);
  });

  it('says nothing when the wire forgot the slug', () => {
    expect(applyLive(frame({ kind: 'archive_changed' }), [], 'k').archiveChanged).toBeUndefined();
  });
});

describe('archive_purged', () => {
  it('carries the target it dropped as well', () => {
    // `archive_purged_payload/2`: `{kind, network_slug, target}` — the target is
    // the display name, the same value `DELETE …/archive/:target` takes.
    const applied = applyLive(
      frame({ kind: 'archive_purged', network_slug: 'azzurra', target: '#vecchio' }),
      [],
      'kerd',
    );
    expect(applied.archiveChanged).toEqual({ slug: 'azzurra', target: '#vecchio' });
  });

  it('is a row that is gone, never a window that comes back', () => {
    // A purge removes scrollback for something the session is not in; a client
    // that turned it into a row or a window would be drawing deleted history.
    const applied = applyLive(
      frame({ kind: 'archive_purged', network_slug: 'azzurra', target: 'anna' }),
      [],
      'kerd',
    );
    expect(applied.archiveChanged?.target).toBe('anna');
    expect(applied.row).toBeNull();
  });
});
