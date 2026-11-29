import { describe, expect, it } from 'vitest';
import { topicUserOf } from './identity';

describe('topicUserOf', () => {
  it('names a user account by its name, not by a network nick', () => {
    expect(topicUserOf({ kind: 'user', id: '33423610', name: 'admin' })).toBe('admin');
  });

  it('names a visitor by its id', () => {
    expect(topicUserOf({ kind: 'visitor', id: '9f2c' })).toBe('visitor:9f2c');
  });

  it('has no name to give when the subject is missing or nameless', () => {
    expect(topicUserOf(null)).toBeNull();
    expect(topicUserOf(undefined)).toBeNull();
    expect(topicUserOf({ kind: 'visitor' })).toBeNull();
    expect(topicUserOf({ kind: 'user', name: '' })).toBeNull();
  });
});
