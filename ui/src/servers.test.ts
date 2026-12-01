import { describe, expect, it } from 'vitest';
import {
  SEED,
  defaultUrl,
  entryFor,
  forgetServer,
  loadServers,
  markDefault,
  normaliseUrl,
  rememberServer,
} from './servers';
import type { Store } from './servers';

const memory = (seed: Record<string, string> = {}): Store & { rows: Record<string, string> } => {
  const rows = { ...seed };
  return {
    rows,
    getItem: (key) => rows[key] ?? null,
    setItem: (key, value) => {
      rows[key] = value;
    },
  };
};

describe('normaliseUrl', () => {
  it('leaves a scheme alone', () => {
    expect(normaliseUrl('https://irc.sindro.me')).toBe('https://irc.sindro.me');
    expect(normaliseUrl('http://192.168.1.40:4000')).toBe('http://192.168.1.40:4000');
  });

  it('adds http to a private address, because a LAN certificate is the exception', () => {
    expect(normaliseUrl('192.168.1.40:4000')).toBe('http://192.168.1.40:4000');
    expect(normaliseUrl('localhost:4000')).toBe('http://localhost:4000');
    expect(normaliseUrl('10.0.0.5')).toBe('http://10.0.0.5');
    expect(normaliseUrl('127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
  });

  it('adds https to a public name', () => {
    expect(normaliseUrl('grappa.kerd.dedyn.io')).toBe('https://grappa.kerd.dedyn.io');
    expect(normaliseUrl('irc.sindro.me/')).toBe('https://irc.sindro.me');
  });

  it('keeps nothing out of an empty string', () => {
    expect(normaliseUrl('   ')).toBe('');
    expect(normaliseUrl('/')).toBe('');
  });
});

describe('entryFor', () => {
  it('names an entry after its host when no name was given', () => {
    expect(entryFor('https://irc.sindro.me/').name).toBe('irc.sindro.me');
    expect(entryFor('https://irc.sindro.me/').id).toBe('irc.sindro.me');
  });

  it('keeps the name the reader gave', () => {
    const entry = entryFor('192.168.1.40:4000', ' Casa ');
    expect(entry).toEqual({ id: '192.168.1.40:4000', name: 'Casa', url: 'http://192.168.1.40:4000' });
  });
});

describe('loadServers', () => {
  it('starts from the public instance on a first run', () => {
    expect(loadServers(memory())).toEqual(SEED.map((entry) => ({ ...entry })));
  });

  it('keeps an empty list empty, instead of falling back on the seeds', () => {
    const store = memory({ 'tazzina.servers': '[]' });
    expect(loadServers(store)).toEqual([]);
  });

  it('survives a row that is not what was written', () => {
    expect(loadServers(memory({ 'tazzina.servers': 'not json' }))).toEqual(
      SEED.map((entry) => ({ ...entry })),
    );
    const partial = memory({
      'tazzina.servers': JSON.stringify([{ url: 'irc.example.org' }, { name: 'x' }, 7]),
    });
    expect(loadServers(partial)).toEqual([
      { id: 'irc.example.org', name: 'irc.example.org', url: 'https://irc.example.org' },
    ]);
  });

  it('does not list the same host twice', () => {
    const store = memory({
      'tazzina.servers': JSON.stringify([
        { url: 'https://irc.example.org' },
        { url: 'https://irc.example.org/' },
      ]),
    });
    expect(loadServers(store)).toHaveLength(1);
  });
});

describe('defaultUrl', () => {
  it('is the first seed before anybody chooses', () => {
    expect(defaultUrl(memory())).toBe(SEED[0].url);
  });

  it('follows the entry that was marked', () => {
    const store = memory();
    markDefault(store, 'irc.sindro.me');
    expect(defaultUrl(store)).toBe('https://irc.sindro.me');
  });

  it('ignores a default the list no longer carries', () => {
    const store = memory({ 'tazzina.server.default': 'https://gone.example.org' });
    expect(defaultUrl(store)).toBe(SEED[0].url);
  });

  it('is nothing at all when the reader removed every entry', () => {
    const store = memory({ 'tazzina.servers': '[]' });
    expect(defaultUrl(store)).toBe('');
  });
});

describe('rememberServer', () => {
  it('adds an address that is new, without touching the default', () => {
    const store = memory();
    const list = rememberServer(store, 'irc.example.org');
    expect(list.map((entry) => entry.id)).toEqual(['irc.sindro.me', 'irc.example.org']);
    expect(defaultUrl(store)).toBe(SEED[0].url);
  });

  it('adds the same host once, and lets a name be added later', () => {
    const store = memory();
    rememberServer(store, 'https://irc.example.org');
    const list = rememberServer(store, 'irc.example.org', 'Prova');
    expect(list).toHaveLength(2);
    expect(list[1].name).toBe('Prova');
  });

  it('does not rename an entry when no name is given', () => {
    const store = memory();
    rememberServer(store, 'irc.example.org', 'Prova');
    const list = rememberServer(store, 'irc.example.org');
    expect(list[1].name).toBe('Prova');
  });

  it('makes the first entry of an empty list the default, so the door has one', () => {
    const store = memory({ 'tazzina.servers': '[]' });
    rememberServer(store, 'localhost:4000');
    expect(defaultUrl(store)).toBe('http://localhost:4000');
  });

  it('keeps what it wrote, so the next read agrees', () => {
    const store = memory();
    rememberServer(store, 'localhost:4000', 'Qui');
    expect(loadServers(store).at(-1)).toEqual({
      id: 'localhost:4000',
      name: 'Qui',
      url: 'http://localhost:4000',
    });
  });
});

/* Two entries, one public and one the reader added: the seeds ship with the
   public instance only, and a second address is a thing a reader does. */
const HOME = { id: 'home.example.org', name: 'Casa', url: 'https://home.example.org' };
const twoOfThem = (): Store & { rows: Record<string, string> } =>
  memory({ 'tazzina.servers': JSON.stringify([SEED[0], HOME]) });

describe('forgetServer', () => {
  it('drops one entry and leaves the rest', () => {
    const store = twoOfThem();
    const list = forgetServer(store, 'irc.sindro.me');
    expect(list.map((entry) => entry.id)).toEqual(['home.example.org']);
    expect(loadServers(store)).toHaveLength(1);
  });

  it('hands the default to what is left when the default itself is dropped', () => {
    const store = twoOfThem();
    markDefault(store, 'irc.sindro.me');
    forgetServer(store, 'irc.sindro.me');
    expect(defaultUrl(store)).toBe('https://home.example.org');
  });

  it('leaves no default behind when the list empties', () => {
    const store = memory({ 'tazzina.servers': JSON.stringify([HOME]) });
    markDefault(store, HOME.url);
    forgetServer(store, HOME.id);
    expect(defaultUrl(store)).toBe('');
  });
});
