import { describe, expect, it } from 'vitest';
import { sortWho, whoRows } from './who';

const user = (over: Record<string, unknown> = {}) => ({
  nick: 'ann',
  user: '~ann',
  host: 'host.example',
  server: 'ergo.test',
  modes: 'H',
  hops: 0,
  realname: 'Ann',
  channel: '#tazzina',
  ...over,
});

describe('a who_reply read as rows', () => {
  it('keeps the five columns the 352 carries and joins the identity once', () => {
    expect(whoRows([user()])).toEqual([
      {
        nick: 'ann',
        identity: '~ann@host.example',
        server: 'ergo.test',
        realname: 'Ann',
        channel: '#tazzina',
        modes: 'H',
        hops: 0,
      },
    ]);
  });

  it('leaves a field the server did not send empty rather than making one up', () => {
    const row = whoRows([user({ realname: null, hops: 'x', host: undefined })])[0];
    expect(row.realname).toBe('');
    expect(row.hops).toBeNull();
    expect(row.identity).toBe('~ann');
  });

  it('drops a row with no nick, because it has nothing to be a row about', () => {
    expect(whoRows([user({ nick: '  ' }), user()])).toHaveLength(1);
  });
});

describe('sorting the roster', () => {
  const rows = whoRows([
    user({ nick: 'Zoe', server: 'b.example', realname: 'zoe' }),
    user({ nick: 'ann', server: 'a.example', realname: '' }),
    user({ nick: 'Bob', server: 'c.example', realname: 'bob' }),
  ]);

  it('sorts by a column, case-insensitively, in the direction asked for', () => {
    expect(sortWho(rows, { column: 'nick', direction: 'asc' }).map((row) => row.nick)).toEqual([
      'ann',
      'Bob',
      'Zoe',
    ]);
    expect(sortWho(rows, { column: 'server', direction: 'desc' }).map((row) => row.server)).toEqual([
      'c.example',
      'b.example',
      'a.example',
    ]);
  });

  it('puts an empty cell last whichever way the column is read', () => {
    // A row with no realname is not evidence about the alphabet: it is a cell
    // nobody filled, and a table that scatters those between the names is
    // unreadable in both directions.
    for (const direction of ['asc', 'desc'] as const) {
      const sorted = sortWho(rows, { column: 'realname', direction });
      expect(sorted[sorted.length - 1].nick).toBe('ann');
    }
  });

  it('breaks ties on the nick, so two rows never swap between renders', () => {
    const tied = whoRows([user({ nick: 'zoe' }), user({ nick: 'Bob' })]);
    expect(sortWho(tied, { column: 'server', direction: 'asc' }).map((row) => row.nick)).toEqual([
      'Bob',
      'zoe',
    ]);
  });

  it('does not touch the rows it was given', () => {
    const before = rows.map((row) => row.nick);
    sortWho(rows, { column: 'nick', direction: 'desc' });
    expect(rows.map((row) => row.nick)).toEqual(before);
  });
});
