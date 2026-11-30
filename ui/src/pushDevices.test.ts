import { describe, expect, it } from 'vitest';
import { deviceName, rosterOrder, shortenAgent } from './pushDevices';

const device = (over: Partial<Parameters<typeof deviceName>[0]>) => ({ id: 1, ...over });

describe('deviceName', () => {
  it('prefers the label somebody typed', () => {
    expect(deviceName(device({ label: 'Telefono', user_agent: 'Mozilla/5.0 Firefox/124.0' }))).toBe(
      'Telefono',
    );
  });

  it('falls back to the browser, shortened', () => {
    expect(
      deviceName(
        device({ user_agent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Firefox/124.0' }),
      ),
    ).toBe('Firefox/124.0');
  });

  it('answers empty when the row says nothing about itself', () => {
    expect(deviceName(device({}))).toBe('');
    expect(deviceName(device({ label: '   ', user_agent: null }))).toBe('');
  });
});

describe('shortenAgent', () => {
  it('drops the comment blocks and keeps the product a reader knows', () => {
    expect(
      shortenAgent(
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/17.4',
      ),
    ).toBe('Safari/17.4');
  });

  it('returns an agent with no product as it came', () => {
    expect(shortenAgent('qualcosa')).toBe('qualcosa');
    expect(shortenAgent('')).toBe('');
  });
});

describe('rosterOrder', () => {
  it('puts the named rows first, then the most recently used', () => {
    const order = rosterOrder([
      device({ id: 1, last_used_at: '2026-01-01T00:00:00Z' }),
      device({ id: 2, label: 'Portatile' }),
      device({ id: 3, last_used_at: '2026-03-01T00:00:00Z' }),
    ]);
    expect(order.map((row) => row.id)).toEqual([2, 3, 1]);
  });

  it('leaves the never-used rows last and does not trust an unparsable instant', () => {
    const order = rosterOrder([
      device({ id: 1 }),
      device({ id: 2, last_used_at: 'non una data' }),
      device({ id: 3, last_used_at: '2026-02-01T00:00:00Z' }),
    ]);
    expect(order.map((row) => row.id)).toEqual([3, 1, 2]);
  });

  it('does not mutate the list it was given', () => {
    const given = [device({ id: 1 }), device({ id: 2, label: 'x' })];
    rosterOrder(given);
    expect(given.map((row) => row.id)).toEqual([1, 2]);
  });
});
