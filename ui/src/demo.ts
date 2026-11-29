import type { GrappaWindow, Message } from './types';

/**
 * A demo account, clearly labelled as such in the header. It exists so the
 * design can be judged before anyone holds a per-client token; not one pixel
 * here claims to be live.
 */
export const demoIdentity = {
  server: 'demo',
  nick: 'tazzina',
  version: '1.7.0',
  protocol: 68,
};

export const demoWindows: GrappaWindow[] = [
  {
    id: 'azzurra/#it-opers',
    name: '#it-opers',
    network: 'azzurra',
    kind: 'channel',
    topic: "Operatori italiani — segnalazioni, ban, e un po' di chiacchiera",
    unread: 3,
    mention: true,
    muted: false,
    e2e: false,
    pinned: true,
    lastActivity: '12:41',
    members: [
      { nick: 'vjt', mode: '@' },
      { nick: 'Sonic', mode: '@' },
      { nick: 'nextime', mode: '+' },
      { nick: 'Lucy', mode: '' },
      { nick: 'Sythos', mode: '' },
      { nick: 'tazzina', mode: '+' },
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
    presence: 'online',
    lastActivity: '12:39',
    members: [
      { nick: 'Guest87449', mode: '' },
      { nick: 'tazzina', mode: '' },
    ],
  },
  {
    id: 'azzurra/#libera-ops',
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
      { nick: 'tazzina', mode: '' },
    ],
  },
  {
    id: 'libera/#rust',
    name: '#rust',
    network: 'libera',
    kind: 'channel',
    topic: 'The Rust programming language — be nice, read the pins',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    lastActivity: 'ieri',
    members: [
      { nick: 'steveklabnik', mode: '+' },
      { nick: 'tazzina', mode: '' },
    ],
  },
  {
    id: 'libera/#tauri',
    name: '#tauri',
    network: 'libera',
    kind: 'channel',
    topic: 'Build smaller, faster, more secure desktop apps',
    unread: 0,
    mention: false,
    muted: false,
    e2e: false,
    lastActivity: 'ieri',
    members: [
      { nick: 'amitguptagwl', mode: '' },
      { nick: 'tazzina', mode: '' },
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
  m('1', 'azzurra/#it-opers', '', '11:58', 'sei entrato in #it-opers', { kind: 'system' }),
  m('2', 'azzurra/#it-opers', 'Sonic', '12:01', 'buongiorno. ieri notte qualcuno ha aperto **400 connessioni** dallo stesso /64, ho messo la subnet in kline per 12 ore'),
  m('3', 'azzurra/#it-opers', 'Sonic', '12:02', 'se rientrano lo rimetto al doppio, tanto il limite lo vedono'),
  m('4', 'azzurra/#it-opers', 'vjt', '12:04', 'bene. scade da solo o te lo ricordi tu?'),
  m('5', 'azzurra/#it-opers', 'nextime', '12:31', "shottino l'ho ricompilato contro la 1.7: il backfill dei gap ora non perde più le righe di join", {
    replyTo: { author: 'vjt', body: 'bene. scade da solo o te lo ricordi tu?' },
  }),
  m('6', 'azzurra/#it-opers', 'Lucy', '12:33', 'Resentin 1.7 in rollout, le notifiche via UnifiedPush reggono anche in doze'),
  m('7', 'azzurra/#it-opers', 'vjt', '12:36', 'il wire è lo stesso per tutti: se un client usa /boot all\'avvio e non fa fan-out per canale, è già promosso. `client_proto` però ditelo', {
    mention: true,
  }),
  m('8', 'azzurra/#it-opers', 'tazzina', '12:38', 'sto provando una UI a bolle sullo stesso bouncer. la tazzina, si chiama', { own: true }),
  m('9', 'azzurra/#it-opers', 'tazzina', '12:38', 'riferimento: https://grappa.chat/it/', { own: true }),
  m('10', 'azzurra/#it-opers', 'Sythos', '12:39', 'bolle? e poi mi dite che Cordiale era troppo nativo'),
  m('11', 'azzurra/#it-opers', 'tazzina', '12:40', 'raduno.jpg', {
    own: true,
    attachment: { kind: 'image', name: 'raduno.jpg', meta: '1,8 MB · 4032 × 3024', ratio: 4 / 3 },
  }),
  m('12', 'azzurra/#it-opers', 'vjt', '12:41', 'carina. quando arriva il pacchetto la guardo con calma'),

  m('20', 'azzurra/Guest87449', '', '12:20', 'conversazione cifrata end-to-end · chiave verificata', { kind: 'system' }),
  m('21', 'azzurra/Guest87449', 'Guest87449', '12:28', 'ciao! mi passi il link della foto di ieri? quella del raduno', { e2e: true }),
  m('22', 'azzurra/Guest87449', 'tazzina', '12:33', 'te la carico qui, così non passa dai soliti host', { own: true, e2e: true }),
  m('23', 'azzurra/Guest87449', 'tazzina', '12:34', 'raduno.jpg', {
    own: true,
    e2e: true,
    attachment: { kind: 'image', name: 'raduno.jpg', meta: '1,8 MB · 4032 × 3024', ratio: 16 / 10 },
  }),
  m('24', 'azzurra/Guest87449', 'Guest87449', '12:39', 'perfetta, grazie. il server la vede solo cifrata, giusto?', { e2e: true }),

  m('30', 'azzurra/#libera-ops', 'grawity', '11:07', 'chi ha i permessi sul canale bot? serve un +o temporaneo'),
  m('31', 'azzurra/#libera-ops', 'tazzina', '11:08', 'fatto, +o per un\'ora'),

  m('40', 'libera/#rust', 'steveklabnik', 'ieri', 'reminder: the poll on edition 2027 is open until friday'),
  m('41', 'libera/#tauri', 'amitguptagwl', 'ieri', 'v2.12 is out, the updater now signs with minisign by default'),
];
