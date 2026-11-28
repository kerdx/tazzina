import type { WireBoot } from './boot';

export interface Probe {
  server: string;
  version: string;
  protocol: number;
  floor: number;
  push: string | null;
}

export interface LoginReply {
  token: string;
  /** `AuthJSONSubjectWire`: a user carries a `name`, a visitor does not. */
  subject: { kind: 'user' | 'visitor' | string; id?: string; name?: string } | null;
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
  call<WireBoot>('boot', { server, token });

/** `POST …/messages`. The echo comes back here *and* on the channel topic. */
export const sendMessage = (server: string, token: string, network: string, channel: string, body: string) =>
  call<{ row: { id?: number; channel?: string } | null }>('send', {
    server,
    token,
    network,
    channel,
    body,
  });

/** `GET …/members`: `{members: [{nick, modes: ["@"]}]}`. */
export const members = (server: string, token: string, network: string, channel: string) =>
  call<{ members?: { nick: string; modes?: string[] }[] }>('members', {
    server,
    token,
    network,
    channel,
  });
