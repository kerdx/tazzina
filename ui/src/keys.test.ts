import { describe, expect, it } from 'vitest';
import { isMac, modalOpen, modLabel } from './keys';

const mac = { platform: 'MacIntel', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)' };
const linux = { platform: 'Linux x86_64', userAgent: 'Mozilla/5.0 (X11; Linux x86_64)' };
const windows = { platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' };

describe('modLabel', () => {
  it('names the command key where there is one', () => {
    expect(isMac(mac)).toBe(true);
    expect(modLabel(mac)).toBe('⌘');
  });

  it('names Ctrl on the machines that have no command key', () => {
    expect(modLabel(linux)).toBe('Ctrl+');
    expect(modLabel(windows)).toBe('Ctrl+');
  });
});

describe('modalOpen', () => {
  /** The least a `ParentNode` has to be for the one selector this asks. */
  const withDialog = (found: boolean) =>
    ({ querySelector: (selector: string) => (found && selector === '[aria-modal="true"]' ? {} : null) }) as unknown as ParentNode;

  it('is true while a dialog is open, so the shortcuts stay quiet', () => {
    expect(modalOpen(withDialog(true))).toBe(true);
  });

  it('is false with no dialog, so the shortcuts fire', () => {
    expect(modalOpen(withDialog(false))).toBe(false);
  });
});
