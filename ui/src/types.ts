export type WindowKind = 'channel' | 'dm';

/**
 * What the user topic says about a window (§4). `pending` and `invited` are
 * windows that exist and are not in; `failed` and `kicked` are windows that were
 * in and are not; `joined` is the only state that carries traffic.
 */
export type WindowState = 'pending' | 'joined' | 'failed' | 'invited' | 'kicked' | 'left';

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
  /** Absent for a window that came from `/boot` before any state event. */
  state?: WindowState;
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
