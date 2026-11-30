import { describe, expect, it } from 'vitest';
import { createdDay } from './channelCreated';

/**
 * `channel_created` carries `created_at` as ISO 8601 UTC
 * (`session_wire.ex::channel_created/3`). The one rule that matters is that the day
 * is read off the string: re-rendering the instant in the reader's zone would move a
 * channel made at 23:30 UTC to the next day.
 */
describe('createdDay', () => {
  it('takes the day the server named', () => {
    expect(createdDay('2024-03-01T23:30:00Z')).toBe('2024-03-01');
    expect(createdDay('2024-03-01T00:00:00Z')).toBe('2024-03-01');
  });

  it('accepts a bare date and a space separator', () => {
    expect(createdDay('2024-03-01')).toBe('2024-03-01');
    expect(createdDay('2024-03-01 09:00:00Z')).toBe('2024-03-01');
  });

  it('answers null for anything that is not one', () => {
    expect(createdDay(undefined)).toBeNull();
    expect(createdDay(null)).toBeNull();
    expect(createdDay('')).toBeNull();
    expect(createdDay('ieri')).toBeNull();
    expect(createdDay('01/03/2024')).toBeNull();
  });

  it('refuses a month or a day out of range instead of rolling it over', () => {
    expect(createdDay('2024-13-01T00:00:00Z')).toBeNull();
    expect(createdDay('2024-03-45T00:00:00Z')).toBeNull();
  });
});
