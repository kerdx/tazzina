export type WindowKind = 'channel' | 'dm';

export interface Member {
  nick: string;
  /** IRC-ish mode prefix, or '' for a plain member. */
  mode: string;
}

export interface GrappaWindow {
  id: string;
  name: string;
  network: string;
  kind: WindowKind;
  topic?: string;
  unread: number;
  mention: boolean;
  muted: boolean;
  e2e: boolean;
  lastActivity: string;
  members: Member[];
}

export type MessageKind = 'message' | 'system' | 'notice';

export interface Attachment {
  kind: 'image' | 'file' | 'audio';
  name: string;
  meta: string;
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
  edited?: boolean;
  replyTo?: { author: string; body: string };
  attachment?: Attachment;
}

export interface Identity {
  server: string;
  nick: string;
  version: string;
  protocol: number;
}
