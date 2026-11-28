export type WindowKind = 'channel' | 'dm';

export interface Member {
  nick: string;
  /** IRC mode prefix (`@`, `+`, `%`, `~`), or '' for a plain member. */
  mode: string;
}

export interface GrappaWindow {
  id: string;
  name: string;
  network: string;
  /** `/boot`'s numeric id: the WS verbs are keyed by it, the REST paths by the slug. */
  networkId?: number;
  kind: WindowKind;
  topic?: string;
  unread: number;
  mention: boolean;
  muted: boolean;
  e2e: boolean;
  pinned?: boolean;
  presence?: 'online' | 'offline' | null;
  lastActivity: string;
  /** The same instant as `lastActivity`, in ms: what the list sorts on. */
  lastAt?: number;
  members: Member[];
}

export type MessageKind = 'message' | 'system';

export interface Attachment {
  kind: 'image' | 'file' | 'audio';
  name: string;
  meta: string;
  /** Rendered aspect ratio for an inline preview, e.g. 16 / 10. */
  ratio?: number;
}

export interface Message {
  id: string;
  windowId: string;
  author: string;
  time: string;
  body: string;
  own?: boolean;
  kind?: MessageKind;
  e2e?: boolean;
  mention?: boolean;
  replyTo?: { author: string; body: string };
  attachment?: Attachment;
}

export interface Identity {
  server: string;
  nick: string;
  version: string;
  protocol: number;
}
