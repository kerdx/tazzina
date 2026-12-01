import { describe, expect, it } from 'vitest';
import slashSource from './slash.ts?raw';
import { COMMANDS, GRANTS, helpText, maskOf, parseSlash } from './slash';

const at = { network: 1, channel: '#tazzina', nick: 'tazzina' };

describe('maskOf', () => {
  it('turns a bare nick into a host mask, and leaves a real mask alone', () => {
    expect(maskOf('Pippo')).toBe('Pippo!*@*');
    expect(maskOf('*!*@evil.example')).toBe('*!*@evil.example');
    expect(maskOf('Pippo!~pippo@host')).toBe('Pippo!~pippo@host');
  });
});

describe('parseSlash', () => {
  it('passes text through untouched, including a slash that is not a command', () => {
    expect(parseSlash('ciao a tutti', at)).toEqual({ kind: 'text', body: 'ciao a tutti' });
    expect(parseSlash('  e/e  ', at)).toEqual({ kind: 'text', body: 'e/e' });
  });

  it('names the nicks of a grant, and defaults to you', () => {
    expect(parseSlash('/op pippo pluto', at)).toEqual({
      kind: 'verb',
      event: 'op',
      payload: { channel: '#tazzina', nicks: ['pippo', 'pluto'] },
    });
    expect(parseSlash('/devoice', at)).toEqual({
      kind: 'verb',
      event: 'devoice',
      payload: { channel: '#tazzina', nicks: ['tazzina'] },
    });
  });

  it('opens a conversation with a nick, message and all', () => {
    expect(parseSlash('/query pippo', at)).toEqual({ kind: 'query', nick: 'pippo' });
    // `/msg` is the same window with the first thing to say already in hand.
    expect(parseSlash('/msg pippo ciao   tu', at)).toEqual({
      kind: 'query',
      nick: 'pippo',
      body: 'ciao   tu',
    });
    // Neither command needs a channel, so neither needs a network either.
    expect(parseSlash('/query pippo', { ...at, network: null })).toEqual({
      kind: 'query',
      nick: 'pippo',
    });
    expect(parseSlash('/query', at).kind).toBe('notice');
  });

  it('asks a server about a person, without a channel or a privilege', () => {
    expect(parseSlash('/whois pippo', at)).toEqual({
      kind: 'verb',
      event: 'whois',
      payload: { nick: 'pippo' },
    });
    // `/who` used to be an alias of this; now the real WHO verb has taken the
    // word, so `/who pippo` asks the roster about a nick instead (below), and
    // `/whois` is the only way to ask the person question.
    expect(parseSlash('/whois pippo', at)).toEqual({
      kind: 'verb',
      event: 'whois',
      payload: { nick: 'pippo' },
    });
    expect(parseSlash('/whois', at).kind).toBe('notice');
  });

  it('rejoins the window it is typed in, and can say the key again', () => {
    // Out and back in is one word, because it is one intention: the two
    // requests behind it are the client's business, not the reader's.
    expect(parseSlash('/rejoin', at)).toEqual({ kind: 'rejoin' });
    // A PART takes the channel off autojoin with its key, so a `+k` channel
    // needs it said again — the one argument this command takes.
    expect(parseSlash('/rejoin parola', at)).toEqual({ kind: 'rejoin', key: 'parola' });
  });

  it('closes the conversation it is typed in, or the one it names', () => {
    // In a DM window the composer's "channel" is the peer's nick, so the bare
    // word is enough — and the row that goes away is the server's.
    expect(parseSlash('/close', { ...at, channel: 'pippo' })).toEqual({
      kind: 'close',
      nick: 'pippo',
    });
    expect(parseSlash('/close pluto', at)).toEqual({ kind: 'close', nick: 'pluto' });
  });

  it('asks who is in the window, and how big the network is', () => {
    // `/who` is a set's question: the channel you type in is the default
    // target, and the field keeps the wire's name even for a mask.
    expect(parseSlash('/who', at)).toEqual({
      kind: 'verb',
      event: 'who',
      payload: { channel: '#tazzina' },
    });
    expect(parseSlash('/who *!*@host.example', at)).toEqual({
      kind: 'verb',
      event: 'who',
      payload: { channel: '*!*@host.example' },
    });

    // `/lusers` alone is the whole request; the optional mask and server are
    // passed on positionally, and a server with no mask is not sent at all.
    expect(parseSlash('/lusers', at)).toEqual({ kind: 'verb', event: 'lusers', payload: {} });

    // `/recover` is the whole ask: one network, no arguments, and the sequence
    // that follows arrives as rows on the user topic rather than as a reply.
    expect(parseSlash('/recover', at)).toEqual({ kind: 'verb', event: 'recover', payload: {} });
    expect(parseSlash('/lusers *', at)).toEqual({
      kind: 'verb',
      event: 'lusers',
      payload: { mask: '*' },
    });
    expect(parseSlash('/lusers * irc.example', at)).toEqual({
      kind: 'verb',
      event: 'lusers',
      payload: { mask: '*', server: 'irc.example' },
    });
  });

  it('asks who a nick was, and what a channel refuses', () => {
    // `whowas` is a person's question with one field fewer than `whois`.
    expect(parseSlash('/whowas pippo', at)).toEqual({
      kind: 'verb',
      event: 'whowas',
      payload: { nick: 'pippo' },
    });
    expect(parseSlash('/whowas', at).kind).toBe('notice');

    // The list is the window you are typing in; no channel argument exists.
    expect(parseSlash('/banlist', at)).toEqual({
      kind: 'verb',
      event: 'banlist',
      payload: { channel: '#tazzina' },
    });
    // An optional letter asks for another type-A list, and is passed on as is:
    // whether the network publishes it is the server's answer, not ours.
    expect(parseSlash('/banlist e', at)).toEqual({
      kind: 'verb',
      event: 'banlist',
      payload: { channel: '#tazzina', mode: 'e' },
    });
  });

  it('prints the member list the client already holds', () => {
    expect(parseSlash('/names', at)).toEqual({ kind: 'names' });
  });

  it('says /list is not this protocol, instead of inventing one', () => {
    const answer = parseSlash('/list', at);
    expect(answer.kind).toBe('notice');
    expect(answer.kind === 'notice' && answer.body).toContain('/list');
  });

  it('addresses a notice to a channel or a nick, the way IRC spells it', () => {
    expect(parseSlash('/notice #tazzina ciao a tutti', at)).toEqual({
      kind: 'notify',
      target: '#tazzina',
      body: 'ciao a tutti',
    });
    expect(parseSlash('/notice pippo guarda qui', at)).toEqual({
      kind: 'notify',
      target: 'pippo',
      body: 'guarda qui',
    });
    expect(parseSlash('/notice', at).kind).toBe('notice');
    // A target without text is not a notice, and neither is text without one.
    expect(parseSlash('/notice pippo', at).kind).toBe('notice');
  });

  it('keeps the spaces of a kick reason', () => {
    expect(parseSlash('/kick pippo basta   così', at)).toEqual({
      kind: 'verb',
      event: 'kick',
      payload: { channel: '#tazzina', nick: 'pippo', reason: 'basta   così' },
    });
  });

  it('invites a nick into the window it was typed in, or into the one it names', () => {
    // RFC 2812 says `INVITE nick #chan`; the payload names them the other way
    // round, which is why the two are read out of the argument list, not the tail.
    expect(parseSlash('/invite alice', at)).toEqual({
      kind: 'verb',
      event: 'invite',
      payload: { channel: '#tazzina', nick: 'alice' },
    });
    expect(parseSlash('/invite alice #altro', at)).toEqual({
      kind: 'verb',
      event: 'invite',
      payload: { channel: '#altro', nick: 'alice' },
    });
  });

  it('asks for a nick, and for a channel when the window is not one', () => {
    const nick = parseSlash('/invite', at);
    expect(nick.kind).toBe('notice');
    expect((nick as { body: string }).body).toMatch(/^Serve un nick/);
    const chan = parseSlash('/invite alice', { ...at, channel: '' });
    expect(chan.kind).toBe('notice');
    expect((chan as { body: string }).body).toMatch(/^Serve un canale/);
  });

  it('does not read a reason out of the invite: the rest is not a sentence', () => {
    // `/invite alice per favore` is not a request with a message — the verb takes
    // a nick and a channel, and a third word is ignored rather than sent.
    expect(parseSlash('/invite alice per favore', at)).toEqual({
      kind: 'verb',
      event: 'invite',
      payload: { channel: '#tazzina', nick: 'alice' },
    });
  });

  it('answers a bare /ban with the list, because that is where the masks are', () => {
    // §2's `ban` row's own gap: the mask an `/unban` needs is readable with
    // `/banlist`, and the two were not joined. The join is the shortest one —
    // `/ban` with no argument asks the question its argument would answer.
    expect(parseSlash('/ban', at)).toEqual({
      kind: 'verb',
      event: 'banlist',
      payload: { channel: '#tazzina' },
    });
    // A conversation has no ban list: it says so instead of asking.
    expect(parseSlash('/ban', { ...at, channel: 'pippo' })).toEqual({
      kind: 'notice',
      body: expect.stringMatching(/^Serve un canale/),
    });
  });

  it('expands a bare nick for ban and unban', () => {
    expect(parseSlash('/ban pippo', at)).toEqual({
      kind: 'verb',
      event: 'ban',
      payload: { channel: '#tazzina', mask: 'pippo!*@*' },
    });
    expect(parseSlash('/unban *!*@evil.example', at)).toEqual({
      kind: 'verb',
      event: 'unban',
      payload: { channel: '#tazzina', mask: '*!*@evil.example' },
    });
  });

  it('sends a mode to the window — and in a conversation the window is the nick', () => {
    // `/mode` never takes a target of its own: it targets the window it is typed
    // in (`slash.ts`). In a conversation that window is the peer's **nick**, which
    // is the form the wire takes for a nick target; what upstream then honours is
    // another matter (only your own nick carries your modes), and the app's own
    // path for those is `/umode`.
    expect(parseSlash('/mode +i', { ...at, channel: 'pippo' })).toEqual({
      kind: 'verb',
      event: 'mode',
      payload: { target: 'pippo', modes: '+i', params: [] },
    });
  });

  it('sends a mode to the window, with its parameters', () => {
    expect(parseSlash('/mode +o pippo', at)).toEqual({
      kind: 'verb',
      event: 'mode',
      payload: { target: '#tazzina', modes: '+o', params: ['pippo'] },
    });
  });

  it('sets a topic with its spaces and clears it when bare', () => {
    expect(parseSlash('/topic benvenuti a tutti', at)).toEqual({
      kind: 'verb',
      event: 'topic',
      payload: { channel: '#tazzina', text: 'benvenuti a tutti' },
    });
    expect(parseSlash('/topic', at)).toEqual({
      kind: 'verb',
      event: 'topic',
      payload: { channel: '#tazzina', text: null },
    });
  });

  it('answers instead of sending when the command is not one it can send', () => {
    const raw = parseSlash('/raw JOIN #x', at);
    const me = parseSlash('/me saluta', at);
    const unknown = parseSlash('/ns identify x', at);
    const help = parseSlash('/help', at);
    for (const parsed of [raw, me, unknown, help]) expect(parsed.kind).toBe('notice');
    expect(help).toEqual({ kind: 'notice', body: helpText() });
    expect(unknown.kind === 'notice' && unknown.body).toContain('/ns');
  });

  it('says what is missing rather than sending a verb without arguments', () => {
    expect(parseSlash('/kick', at).kind).toBe('notice');
    // `/ban` is the exception and it is not a hole: with no mask it asks for the
    // list, which is a verb that *wants* no argument (`/banlist`) — the test above
    // pins it, and the one that used to sit here said «notice» for a question that
    // has a better answer.
    expect(parseSlash('/unban', at).kind).toBe('notice');
    // `/oper` is a notice on purpose: the composer's history survives a reload,
    // and a password in it would outlive the session. The verb has two other
    // doors — the network pane and the CLI.
    const oper = parseSlash('/oper admin s3cret', at);
    expect(oper.kind).toBe('notice');
    expect(oper.kind === 'notice' && oper.body).toMatch(/cronologia|history/);
    expect(parseSlash('/mode', at).kind).toBe('notice');
    expect(parseSlash('/', at).kind).toBe('notice');
  });

  it('refuses a verb when no network id was mapped', () => {
    const parsed = parseSlash('/op pippo', { ...at, network: null });
    expect(parsed.kind).toBe('notice');
  });

  it('is case-insensitive on the command, not on the nick', () => {
    expect(parseSlash('/OP Pippo', at)).toEqual({
      kind: 'verb',
      event: 'op',
      payload: { channel: '#tazzina', nicks: ['Pippo'] },
    });
  });
});

describe('window commands', () => {
  it('joins a channel, with its key when one is given', () => {
    expect(parseSlash('/join #prova', at)).toEqual({ kind: 'join', channel: '#prova' });
    expect(parseSlash('/join #prova segreta', at)).toEqual({
      kind: 'join',
      channel: '#prova',
      key: 'segreta',
    });
  });

  it('refuses a join without a channel marker', () => {
    expect(parseSlash('/join', at).kind).toBe('notice');
    expect(parseSlash('/join prova', at).kind).toBe('notice');
  });

  it('parts the window you are typing in, reason and all', () => {
    expect(parseSlash('/part', at)).toEqual({ kind: 'part' });
    expect(parseSlash('/part vado a   dormire', at)).toEqual({ kind: 'part', reason: 'vado a   dormire' });
  });
});

describe('COMMANDS', () => {
  it('is exactly the list the parser accepts, read from the parser itself', () => {
    // The switch below is the source of truth and the type system cannot see it.
    // So this test reads the file, the way `src-tauri/src/lib.rs` reads itself for
    // the snake_case rule. Both directions matter: a word Tab offers and Enter
    // refuses is a lie, and a command the parser has that Tab never offers is
    // invisible to a reader who only knows Tab.
    // Both spellings in this file: `case 'kick': {` opens a block, `case 'ban':`
    // shares the next one.
    const cases = [...slashSource.matchAll(/^ {4}case '([a-z]+)':/gm)].map((match) => match[1]);
    expect(cases.length).toBeGreaterThan(10);
    expect([...cases, ...GRANTS].sort()).toEqual([...COMMANDS].sort());
  });
});

describe('the read-only server queries', () => {
  it('asks the two bare ones with nothing at all', () => {
    // No arguments, no positional framing: the payload is empty and the server
    // primes its own accumulator.
    expect(parseSlash('/info', at)).toEqual({ kind: 'verb', event: 'info', payload: {} });
    expect(parseSlash('/version', at)).toEqual({
      kind: 'verb',
      event: 'version',
      payload: {},
    });
  });

  it('names the optional target server, and sends nothing for a blank one', () => {
    expect(parseSlash('/motd', at)).toEqual({ kind: 'verb', event: 'motd', payload: {} });
    expect(parseSlash('/motd irc.example', at)).toEqual({
      kind: 'verb',
      event: 'motd',
      payload: { target: 'irc.example' },
    });
    expect(parseSlash('/admin', at)).toEqual({ kind: 'verb', event: 'admin', payload: {} });
    expect(parseSlash('/admin irc.example', at)).toEqual({
      kind: 'verb',
      event: 'admin',
      payload: { target: 'irc.example' },
    });
  });
});

describe('/links', () => {
  it('asks for the whole mesh, or the servers a mask names', () => {
    expect(parseSlash('/links', at)).toEqual({ kind: 'verb', event: 'links', payload: {} });
    expect(parseSlash('/links irc.example', at)).toEqual({
      kind: 'verb',
      event: 'links',
      payload: { mask: 'irc.example' },
    });
  });
});

describe('explicit away', () => {
  it('needs a reason, and sends the reason only', () => {
    // The wire wants the reason present when setting away; a bare `/away` is a
    // notice here rather than a refusal from the server.
    expect(parseSlash('/away', at).kind).toBe('notice');
    expect(parseSlash('/away pranzo veloce', at)).toEqual({
      kind: 'verb',
      event: 'away',
      payload: { reason: 'pranzo veloce' },
    });
    // The slug travels with the verb door, not from here.
    expect(parseSlash('/away pranzo', at)).not.toHaveProperty('payload.slug');
  });

  it('comes back with no payload at all', () => {
    expect(parseSlash('/back', at)).toEqual({ kind: 'verb', event: 'away', payload: {} });
  });
});
