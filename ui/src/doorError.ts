import { t } from './i18n';
import type { Key, Values } from './i18n';

/** Whatever translates keys — `t` at module level, `useT()` inside a render. */
type Say = (key: Key, values?: Values) => string;

/** The host a reader typed, for a message that has to name it back. */
export function hostOf(server: string): string {
  return server
    .trim()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/[/?#].*$/, '');
}

/**
 * What to tell the reader when a login did not happen.
 *
 * The address belongs in the answer: the field is remembered from the last
 * session, so the host that did not answer is often not the one the reader had
 * in mind, and «non raggiungo il server» reads like a bug in the client when it
 * is a stale name in a field.
 *
 * A name that does not resolve gets its own sentence, before the generic one:
 * the transport reports both through «error sending request», and "renew the
 * dynamic DNS record" is a different job from "switch the box on".
 */
export interface Explanation {
  /** The sentence a reader can act on, in their language. */
  text: string;
  /** What the transport said, verbatim: for a bug report, not for reading. */
  detail?: string;
}

export function explain(
  problem: unknown,
  server: string,
  say: Say = t,
  credential: 'password' | 'token' = 'password',
): Explanation {
  const raw = textOf(problem);
  const host = hostOf(server);
  switch (kindOf(raw)) {
    case 'nodata':
      return { text: say('door.errorNoAddress', { host }), detail: raw };
    case 'dns':
      return { text: say('door.errorDns', { host }), detail: raw };
    case 'unreachable':
      return { text: say('door.errorUnreachable', { host }), detail: raw };
    case 'timeout':
      return { text: say('door.errorTimeout', { host, seconds: PROBE_SECONDS }), detail: raw };
    case 'rejected':
      // The same 401 signs two different failures. Telling a reader who typed a
      // password that their token was revoked is the wrong sentence in the
      // moment they are most likely to need the right one.
      return {
        text: say(
          credential === 'token' ? 'door.errorRejectedToken' : 'door.errorRejectedPassword',
          {},
        ),
        detail: raw,
      };
    case 'scope':
      return { text: say('door.errorScope', {}), detail: raw };
    case 'badcode':
      return { text: say('door.errorBadCode', {}), detail: raw };
    default:
      // Nothing recognised. What the transport says in that case is a sentence
      // from its own dictionary — «Failed to execute 'json' on 'Response'…»,
      // «error sending request for url (…)» — which is not news a reader can
      // act on, and inside an Italian card it reads as a bug in the client. It
      // goes to the disclosure, where a bug report can find it.
      return { text: say('door.errorUnknown', { host }), detail: raw };
  }
}

/**
 * True when the address is what failed, not the credential.
 *
 * A remembered server whose name is gone is the ordinary way a login stops
 * working, and the reader's reflex is to retype the nick: the field has to take
 * the blame visibly, or the same wrong address is submitted again.
 */
/** True when the server refused the credential, not the address. */
export function isCredentialRefusal(problem: unknown): boolean {
  return kindOf(textOf(problem)) === 'rejected';
}

export function blamesAddress(problem: unknown): boolean {
  const kind = kindOf(textOf(problem));
  return kind === 'nodata' || kind === 'dns' || kind === 'unreachable' || kind === 'timeout';
}

/**
 * How long an address has to answer before the door stops asking.
 *
 * Eight seconds is longer than a slow handshake and shorter than a reader's
 * patience: past that the honest answer is «not yet», not a spinner forever.
 */
export const PROBE_SECONDS = 8;

type Kind = 'nodata' | 'dns' | 'unreachable' | 'timeout' | 'rejected' | 'scope' | 'badcode' | 'other';

function textOf(problem: unknown): string {
  return problem instanceof Error ? problem.message : String(problem);
}

function kindOf(text: string): Kind {
  // EAI_NODATA, before EAI_NONAME: the name exists and the resolver answered
  // with an empty answer, which is a filter talking, not a missing record.
  if (/no address associated with (host ?name)|nodata/i.test(text)) return 'nodata';
  if (/dns error|failed to lookup|name or service not known|name resolution/i.test(text)) {
    return 'dns';
  }
  // Before the generic failures: a request that ran out of time is not a
  // refusal, and the advice differs — one is «switch it on», the other «it
  // answered too late, or never».
  if (/timeout|timed out|aborterror|the user aborted/i.test(text)) return 'timeout';
  if (/failed to fetch|networkerror|load failed|error sending request|connection refused/i.test(text)) {
    return 'unreachable';
  }
  // Before the generic 401: a wrong second factor also arrives as a 401, and
  // «nick or password wrong» is the wrong sentence for a mistyped code. The
  // challenge it was answered against is burned, so the advice is to let the
  // door ask again, not to retype the same code.
  if (/invalid_two_factor/.test(text)) return 'badcode';
  if (/\b401\b|invalid_credentials/.test(text)) return 'rejected';
  if (/\b403\b|client_token_scope/.test(text)) return 'scope';
  return 'other';
}
