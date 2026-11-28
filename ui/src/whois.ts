import { t } from './i18n';

/**
 * One `/WHOIS` answer, read from the `whois_bundle` event.
 *
 * The bundle is grappa's, so the field names are its spelling, never ours:
 * `target` is the nick asked about, `user`/`host` the 311 identity, and
 * `actually_host` the host the peer is *really* behind (a vhost hides `host`).
 * A bundle for a nick nobody holds is all-null — see `whoisHasFields`.
 */
export type WhoisBundle = Record<string, unknown>;

function text(bundle: WhoisBundle, key: string): string | null {
  const value = bundle[key];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function flag(bundle: WhoisBundle, key: string): boolean {
  return bundle[key] === true;
}

/**
 * Does this bundle carry any answer at all?
 *
 * bahamut answers 401 and then 318 unconditionally, so a WHOIS for a nick
 * nobody holds still produces a bundle with every field null. Rendering that as
 * an empty card would look like a client bug rather than an absent person.
 */
export function whoisHasFields(bundle: WhoisBundle): boolean {
  return (
    text(bundle, 'user') !== null ||
    text(bundle, 'host') !== null ||
    text(bundle, 'realname') !== null ||
    text(bundle, 'server') !== null ||
    text(bundle, 'account') !== null ||
    text(bundle, 'away_message') !== null ||
    flag(bundle, 'is_operator') ||
    flag(bundle, 'using_ssl') ||
    flag(bundle, 'is_registered') ||
    Array.isArray(bundle.channels)
  );
}

/**
 * The host a ban mask should name: the real one when the network exposes it,
 * the visible one otherwise. `null` means "ask again later" — a ban built on a
 * guess bans the wrong person.
 */
export function whoisHost(bundle: WhoisBundle): string | null {
  return text(bundle, 'actually_host') ?? text(bundle, 'host');
}

/** `nick!user@host` when there is an identity, `nick` alone when there is not. */
export function whoisIdentity(target: string, bundle: WhoisBundle): string {
  const user = text(bundle, 'user');
  const host = whoisHost(bundle);
  return user !== null && host !== null ? `${target}!${user}@${host}` : target;
}

/**
 * The one line a card needs for a reader who does not open it: who the nick is,
 * in the words the chrome already uses.
 */
export function whoisSummary(target: string, bundle: WhoisBundle): string {
  if (!whoisHasFields(bundle)) return t('rail.whois.empty', { nick: target });
  const bits = [whoisIdentity(target, bundle)];
  const realname = text(bundle, 'realname');
  if (realname !== null) bits.push(`(${realname})`);
  const server = text(bundle, 'server');
  if (server !== null) bits.push(t('rail.whois.on', { server }));
  const channels = Array.isArray(bundle.channels)
    ? bundle.channels.map(String).filter(Boolean)
    : [];
  if (channels.length > 0) bits.push(channels.join(' '));
  return bits.join(' · ');
}

/** The key `hosts` is stored under: one map, two networks, no collisions. */
export function hostKey(network: string, nick: string): string {
  return `${network}/${nick.toLowerCase()}`;
}
