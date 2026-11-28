import type { GrappaWindow } from './types';

export interface Probe {
  server: string;
  version: string;
  protocol: number;
  floor: number;
  push: string | null;
}

export interface LoginReply {
  token: string;
  subject: unknown;
}

type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;

/**
 * Two transports, one surface. Inside Tauri the commands are Rust and the
 * network never touches the webview (grappa sends no CORS headers, so a plain
 * `fetch` from a `tauri://` origin would be refused). In a browser, the dev
 * proxy in `crates/tazzina-serve` does the same job over HTTP.
 */
function invoke(): Invoke | null {
  const internals = (
    window as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }
  ).__TAURI_INTERNALS__;
  return internals?.invoke ?? null;
}

async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
  const tauri = invoke();
  if (tauri) return (await tauri(command, args)) as T;
  const response = await fetch(`/dev/${command}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(args),
  });
  const body = (await response.json()) as T & { error?: string };
  if (!response.ok || body?.error) {
    throw new Error(body?.error ?? `http ${response.status}`);
  }
  return body;
}

export const probe = (server: string) => call<Probe>('probe', { server });

export const login = (server: string, identifier: string, password: string) =>
  call<LoginReply>('login', { server, identifier, password });

export const boot = (server: string, token: string) =>
  call<{ networks: unknown; channels: unknown; heads: unknown }>('boot', {
    server,
    token,
  });

/**
 * Best-effort mapping of `GET /boot` onto the chat-shaped view model.
 *
 * Deliberately tolerant: the row shapes are the server's contract, not this
 * client's guess, so anything unrecognised yields `null` and the caller says
 * "connected, but this payload is not a shape I can draw yet" instead of
 * inventing a conversation.
 */
export function windowsFromBoot(payload: unknown): GrappaWindow[] | null {
  const root = payload as { channels?: Record<string, unknown> } | null;
  const channels = root?.channels;
  if (!channels || typeof channels !== 'object') return null;

  const windows: GrappaWindow[] = [];
  for (const [network, list] of Object.entries(channels)) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      const record = entry as Record<string, unknown>;
      const name =
        (record.name as string) ??
        (record.channel as string) ??
        (record.target as string) ??
        null;
      if (!name) continue;
      windows.push({
        id: `${network}/${name}`,
        name,
        network,
        kind: name.startsWith('#') || name.startsWith('&') ? 'channel' : 'dm',
        topic: (record.topic as string) ?? undefined,
        unread: Number(record.unread_count ?? record.unread ?? 0) || 0,
        mention: Boolean(record.mention ?? record.mentioned),
        muted: Boolean(record.muted),
        e2e: Boolean(record.e2e ?? record.encrypted),
        lastActivity: '',
        members: [],
      });
    }
  }
  return windows.length > 0 ? windows : null;
}
