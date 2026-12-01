import { t } from './i18n';

/**
 * One `/WHOIS` answer, as the session read it.
 *
 * The bundle is grappa's, so the field names are its spelling, never ours:
 * `target` is the nick asked about, `user`/`host` the 311 identity, and
 * `actually_host` the host the peer is *really* behind (a vhost hides `host`).
 * Reading those seven answers — which host a ban should name, the identity, the
 * hop count of an answer that has none — was `whois.ts`'s job on every render; it
 * is `crates/tazzina-doors/src/numerics.rs`'s now, and `with_numerics` writes the
 * result on the bundle as `facts`. What is left here is the one line a reader
 * needs without opening the card, which is copy and lives in the catalogue.
 */
export type WhoisBundle = Record<string, unknown>;

/** What a `whois_bundle` says, once: `numerics::WhoisFacts`, camelCased. */
export interface WhoisFacts {
  /** The host a ban mask should name: the real one when the network exposes it. */
  host: string | null;
  /** `nick!user@host` when there is an identity, `nick` alone when there is not. */
  identity: string;
  realname: string | null;
  server: string | null;
  idle: number | null;
  away: string | null;
  channels: string[];
  isOperator: boolean;
  isRegistered: boolean;
  usingSsl: boolean;
  /** Whether the bundle carries any answer at all. */
  hasFields: boolean;
}

const EMPTY: WhoisFacts = {
  host: null,
  identity: '',
  realname: null,
  server: null,
  idle: null,
  away: null,
  channels: [],
  isOperator: false,
  isRegistered: false,
  usingSsl: false,
  hasFields: false,
};

/**
 * The reading the session wrote on the bundle, or an empty one.
 *
 * A bundle that did not go through the seam is the same thing as one with no
 * answer in it: this returns nothing rather than deriving a second time, and the
 * card says «nessuna risposta» instead of guessing.
 */
export function factsOf(bundle: WhoisBundle | null | undefined): WhoisFacts {
  const delivered = bundle?.facts;
  if (delivered === null || typeof delivered !== 'object') return EMPTY;
  return delivered as WhoisFacts;
}

/**
 * The host a ban mask should name: the real one when the network exposes it,
 * the visible one otherwise. `null` means "ask again later" — a ban built on a
 * guess bans the wrong person. The reading is `numerics::whois_facts`'s; this is
 * the name the app already asked it by.
 */
export function whoisHost(bundle: WhoisBundle): string | null {
  return factsOf(bundle).host;
}

/**
 * The one line a card needs for a reader who does not open it: who the nick is,
 * in the words the chrome already uses.
 *
 * A sentence, so it is assembled here: the facts are the session's, the words are
 * the catalogue's, and a server name that has to read «su irc.example.org» is copy
 * this file cannot hand to Rust without a second catalogue.
 */
export function whoisSummary(target: string, bundle: WhoisBundle): string {
  const facts = factsOf(bundle);
  if (!facts.hasFields) return t('rail.whois.empty', { nick: target });
  const bits = [facts.identity || target];
  if (facts.realname !== null) bits.push(`(${facts.realname})`);
  if (facts.server !== null) bits.push(t('rail.whois.on', { server: facts.server }));
  if (facts.channels.length > 0) bits.push(facts.channels.join(' '));
  return bits.join(' · ');
}

/** The key `hosts` is stored under: one map, two networks, no collisions. */
export function hostKey(network: string, nick: string): string {
  return `${network}/${nick.toLowerCase()}`;
}
