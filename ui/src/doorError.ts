import { t } from './i18n';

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
export function explain(problem: unknown, server: string): string {
  const text = problem instanceof Error ? problem.message : String(problem);
  const host = hostOf(server);
  if (/dns error|failed to lookup|name or service not known|name resolution/i.test(text)) {
    return t('door.errorDns', { host, text });
  }
  if (/failed to fetch|networkerror|load failed|error sending request|connection refused/i.test(text)) {
    return t('door.errorUnreachable', { host, text });
  }
  if (/\b401\b|invalid_credentials/.test(text)) {
    return t('door.errorRejected', { text });
  }
  if (/\b403\b|client_token_scope/.test(text)) {
    return t('door.errorScope', { text });
  }
  return text;
}
