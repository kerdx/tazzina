import { describe, expect, it } from 'vitest';
import { WHO_COLUMNS, sortWho, whoRows } from './who';

/** The places `numerics::dress_who` writes: one `[ascending, descending]` per column. */
function placedAt(places: Record<string, [number, number]>): Record<string, [number, number]> {
  const out: Record<string, [number, number]> = {};
  for (const column of WHO_COLUMNS) out[column] = places[column] ?? [0, 0];
  return out;
}

const ann = {
  nick: 'ann',
  identity: '~ann@host.example',
  server: 'a.example',
  realname: '',
  channel: '#tazzina',
  modes: 'H',
  hops: null,
  at: placedAt({ nick: [0, 1], identity: [0, 0], server: [0, 0], realname: [1, 1], channel: [0, 0] }),
};

const zoe = {
  nick: 'Zoe',
  identity: '~zoe@b.example',
  server: 'b.example',
  realname: 'zoe',
  channel: '#tazzina',
  modes: 'H@',
  hops: null,
  at: placedAt({ nick: [1, 0], identity: [1, 0], server: [1, 0], realname: [0, 0], channel: [1, 0] }),
};

describe('the /who table', () => {
  it('reads the places the session wrote, and keeps the row that has them', () => {
    // The places are a map, not a list: a test for an array rejected every row and
    // the dialog said «nessun risultato» about an answer the thread had just drawn.
    expect(whoRows([ann, zoe]).map((row) => row.nick)).toEqual(['ann', 'Zoe']);
    // An element the server named no nick for carries no places: it is not a row.
    expect(whoRows([ann, { server: 'ergo.test' }, zoe])).toHaveLength(2);
  });

  it('sorts by the pair of the column the reader picked', () => {
    const rows = whoRows([ann, zoe]);
    expect(sortWho(rows, { column: 'nick', direction: 'asc' }).map((r) => r.nick)).toEqual([
      'ann',
      'Zoe',
    ]);
    expect(sortWho(rows, { column: 'nick', direction: 'desc' }).map((r) => r.nick)).toEqual([
      'Zoe',
      'ann',
    ]);
  });
});
