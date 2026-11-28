import type { GrappaWindow, Message } from './types';

/**
 * A demo account. Nothing here claims to be live: the chat pane says "demo" in
 * the header while it runs on this data, and the composer explains that sending
 * needs a real connection. It exists so the design can be judged before a token.
 */
export const demoIdentity = {
  server: 'demo',
  nick: 'kerd',
  version: '1.7.0',
  protocol: 68,
};

export const demoWindows: GrappaWindow[] = [
  {
    id: 'azzurra/#it-opers',
    name: '#it-opers',
    network: 'azzurra',
    kind: 'channel',
    topic: 'Operatori italiani · segnalazioni, ban, e un po\' di chiacchiera',
    unread: 6,
    mention: true,
    muted: false,
    e2e: false,
    lastActivity: '12:41',
    members: [
      { nick: 'vjt', mode: '@' },
      { nick: 'Sonic', mode: '@' },
      { nick: 'nextime', mode: '+' },
      { nick: 'Lucy', mode: '' },
      { nick: 'Sythos', mode: '' },
      { nick: 'kerd', mode: '+' },
    ],
  },
  {
    id: 'azzurra/libera-ops',
    name: '#libera-ops',
    network: 'azzurra',
    kind: 'channel',
    topic: 'Staff Libera.Chat',
    unread: 0,
    mention: false,
    muted: true,
    e2e: false,
    lastActivity: '11:08',
    members: [
      { nick: 'grawity', mode: '@' },
      { nick: 'kerd', mode: '' },
    ],
  },
  {
    id: 'azzurra/Guest87449',
    name: 'Guest87449',
    network: 'azzurra',
    kind: 'dm',
    unread: 2,
    mention: false,
    muted: false,
    e2e: true,
    lastActivity: '12:39',
    members: [
      { nick: 'Guest87449', mode: '' },
      { nick: 'kerd', mode: '' },
    ],
  },
  {
    id: 'libera/#rust',
    name: '#rust',
    network: 'libera',
    kind: 'channel',
    topic: 'The Rust programming language · be nice, read the pins',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    lastActivity: 'ieri',
    members: [
      { nick: 'steveklabnik', mode: '+' },
      { nick: 'kerd', mode: '' },
    ],
  },
  {
    id: 'libera/#tauri',
    name: '#tauri',
    network: 'libera',
    kind: 'channel',
    topic: 'Tauri: build smaller, faster, more secure desktop apps',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    lastActivity: 'ieri',
    members: [
      { nick: 'amitguptagwl', mode: '' },
      { nick: 'kerd', mode: '' },
    ],
  },
];

const m = (
  id: string,
  windowId: string,
  author: string,
  time: string,
  body: string,
  extra: Partial<Message> = {},
): Message => ({ id, windowId, author, time, body, ...extra });

export const demoMessages: Message[] = [
  m('1', 'azzurra/#it-opers', '', '11:58', 'azzzurra.chat — #it-opers', { kind: 'system' }),
  m('2', 'azzurra/#it-opers', 'Sonic', '12:02', 'buongiorno. ieri notte qualcuno ha aperto 400 connessioni dallo stesso /64, ho messo la subnet in ban temporaneo'),
  m('3', 'azzurra/#it-opers', 'vjt', '12:04', 'bene. il kline scade da solo o te lo ricordi tu?'),
  m('4', 'azzurra/#it-opers', 'Sonic', '12:05', '12 ore, poi si toglie. se rientrano lo rimetto al doppio'),
  m(
    '5',
    'azzurra/#it-opers',
    'nextime',
    '12:31',
    'shottino l\'ho ricompilato contro la 1.7: il backfill dei gap ora non perde più le righe di join',
    {
      replyTo: { author: 'Sonic', body: 'bene. il kline scade da solo o te lo ricordi tu?' },
    },
  ),
  m('6', 'azzurra/#it-opers', 'Lucy', '12:33', 'Resentin 1.7 in rollout, le notifiche via UnifiedPush reggono anche in doze'),
  m(
    '7',
    'azzurra/#it-opers',
    'kerd',
    '12:36',
    'sto provando una UI a bolle sullo stesso bouncer. la tazzina, si chiama',
    { own: true },
  ),
  m('8', 'azzurra/#it-opers', 'Sythos', '12:38', 'bolle? e poi mi dite che Cordiale era troppo nativo 😄'),
  m(
    '9',
    'azzurra/#it-opers',
    'vjt',
    '12:41',
    'a me interessa che parli lo stesso wire. se usa /boot all\'avvio e non fa fan-out per canale, è già promossa',
    { replyTo: { author: 'kerd', body: 'sto provando una UI a bolle sullo stesso bouncer. la tazzina, si chiama' } },
  ),

  m('10', 'azzurra/Guest87449', '', '12:20', 'conversazione cifrata end-to-end · la chiave è stata verificata', {
    kind: 'system',
  }),
  m('11', 'azzurra/Guest87449', 'Guest87449', '12:28', 'ciao! mi passi il link della foto di ieri? quella del raduno', { e2e: true }),
  m('12', 'azzurra/Guest87449', 'kerd', '12:33', 'te lo carico qui, così non passa dai soliti host', { own: true, e2e: true }),
  m('13', 'azzurra/Guest87449', 'kerd', '12:34', 'raduno.jpg', {
    own: true,
    e2e: true,
    attachment: { kind: 'image', name: 'raduno.jpg', meta: '1,8 MB · 4032×3024' },
  }),
  m('14', 'azzurra/Guest87449', 'Guest87449', '12:39', 'perfetta, grazie. il server la vede solo cifrata, giusto?', { e2e: true }),

  m('15', 'azzurra/libera-ops', 'grawity', '11:07', 'chi ha i permessi sul canale bot? serve un +o temporaneo'),
  m('16', 'azzurra/libera-ops', 'kerd', '11:08', 'fatto, +o per un\'ora'),

  m('17', 'libera/#rust', 'steveklabnik', 'ieri', 'reminder: the poll on edition 2027 is open until friday'),
  m('18', 'libera/#tauri', 'amitguptagwl', 'ieri', 'v2.12 is out, the updater now signs with minisign by default'),
];

export function groupByWindow(messages: Message[]): Map<string, Message[]> {
  const map = new Map<string, Message[]>();
  for (const message of messages) {
    const list = map.get(message.windowId);
    if (list) list.push(message);
    else map.set(message.windowId, [message]);
  }
  return map;
}
