import { describe, expect, it } from 'vitest';
import { phrase, phrased } from './phrased';
import { adopt } from './live';
import type { Message } from './types';

function row(over: Partial<Message> = {}): Message {
  return {
    id: 'local-1',
    windowId: 'azzurra/$server',
    author: '',
    time: '',
    body: '',
    kind: 'system',
    ...over,
  };
}

describe('phrase', () => {
  it('says a peer is away without inventing a reason', () => {
    expect(
      phrase({ kind: 'peer_away', sender: '', meta: { peer: 'pluto', message: 'torno' } }),
    ).toBe('pluto è assente: torno');
  });

  it('names the window a refusal was about', () => {
    // The event carries no channel: the row already knows which window it belongs
    // to, so the name is the caller's to pass.
    expect(
      phrase(
        { kind: 'join_failed', sender: '', meta: { reason: 'invite only', numeric: '473' } },
        '#chiuso',
      ),
    ).toBe('#chiuso: non sono entrato — invite only (473)');
  });

  it('draws a topology row with em dashes for what the server did not send', () => {
    expect(
      phrase({ kind: 'links_row', sender: '', meta: { server: 'a.test', hopcount: 1 } }),
    ).toContain('a.test → — (1)');
  });

  it('says when the server capped what it looked at', () => {
    expect(phrase({ kind: 'mentions_truncated', sender: '', meta: {} })).toBe(
      '…oltre il limite che il server ha guardato',
    );
  });

  it('refuses a recovery step this build does not know', () => {
    // The steps are the server's: drawing a sixth would be narrating a sequence the
    // client cannot know.
    expect(phrase({ kind: 'recover_progress', sender: '', meta: { step: 'teleport' } })).toBeNull();
    expect(
      phrase({ kind: 'recover_progress', sender: '', meta: { step: 'nick', status: 'ok' } }),
    ).toBe('recupero identità · ripresa del nick: fatto');
  });

  it('keeps an unknown reason token as it came', () => {
    expect(
      phrase({ kind: 'recover_result', sender: '', meta: { outcome: 'failed', reason: 'età' } }),
    ).toBe('recupero fallito — età');
  });

  it('has no sentence for a kind it does not know, and no row is invented', () => {
    expect(phrase({ kind: 'from_the_future', sender: '', meta: {} })).toBeNull();
    expect(phrase(undefined)).toBeNull();
  });
});

describe('phrased', () => {
  it('fills the words and reads the clock, but only when the fold left them empty', () => {
    const said = phrased(
      row({ event: { kind: 'away', sender: '', meta: { state: 'away' } }, at: 1_700_000_000_000 }),
    );
    expect(said.body).toBe('sei assente');
    expect(said.time).not.toBe('');
    // `at` is data and stays data: a reader who changes the clock format gets the
    // new format instead of a frozen string.
    expect(said.at).toBe(1_700_000_000_000);
  });

  it('leaves a row that already says something alone', () => {
    const said = phrased(row({ body: 'parole del server', time: '10:00' }));
    expect(said.body).toBe('parole del server');
    expect(said.time).toBe('10:00');
  });
});

describe('adopt', () => {
  it('takes the fold’s windows and phrases its rows', () => {
    const applied = adopt({
      windows: [{ id: 'azzurra/$server', name: '$server', network: 'azzurra' } as never],
      rows: [
        row({ event: { kind: 'awareness', sender: '', meta: {} } }),
        row({ event: { kind: 'away', sender: '', meta: { state: 'present' } } }),
      ],
      changed: false,
    });
    expect(applied.windows).toHaveLength(1);
    // An event nobody knows leaves the body empty rather than inventing words.
    expect(applied.rows?.[0].body).toBe('');
    expect(applied.rows?.[1].body).toBe('sei di nuovo presente');
  });

  it('puts a digest under the name the panes read', () => {
    const applied = adopt({
      windows: [],
      frame: { kind: 'whois', target: 'vjt', bundle: { nick: { nick: 'vjt' } } },
    });
    expect(applied.whois?.target).toBe('vjt');
    const identity = adopt({
      windows: [],
      frame: { kind: 'identity', networkId: 7, account: 'kerd', identified: true },
    });
    expect(identity.identity).toEqual({ networkId: 7, account: 'kerd', identified: true });
    // A digest this build does not know is not guessed at.
    expect(adopt({ windows: [], frame: { kind: 'from_the_future' } }).whois).toBeUndefined();
  });

  it('names a pairing push for the pane that files it', () => {
    const offered = adopt({
      windows: [],
      frame: {
        kind: 'pairing_offered',
        rendezvousId: 'r1',
        curve: 'c29tZQ',
        expiresAt: '2026-12-01T12:00:00Z',
      },
    });
    expect(offered.e2ePairing).toEqual({
      kind: 'offered',
      rendezvousId: 'r1',
      curve: 'c29tZQ',
      expiresAt: '2026-12-01T12:00:00Z',
    });
    // A doorbell says which message to fetch and nothing about what it says.
    const doorbell = adopt({
      windows: [],
      frame: { kind: 'pairing_message', rendezvousId: 'r1', seq: 2, from: 'joiner' },
    });
    expect(doorbell.e2ePairing).toEqual({
      kind: 'message',
      rendezvousId: 'r1',
      seq: 2,
      from: 'joiner',
    });
    const closed = adopt({
      windows: [],
      frame: { kind: 'pairing_closed', rendezvousId: 'r1', reason: 'replaced' },
    });
    expect(closed.e2ePairing).toEqual({ kind: 'closed', rendezvousId: 'r1', reason: 'replaced' });
  });

  it('carries the flags a caller acts on', () => {
    const applied = adopt({ windows: [], severed: true, counts: true, badge: 3 });
    expect(applied.severed).toBe(true);
    expect(applied.counts).toBe(true);
    expect(applied.badge).toBe(3);
  });
});
