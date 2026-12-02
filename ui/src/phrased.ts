import { clockOf } from './displayPrefs';
import { systemLine } from './systemLine';
import { t } from './i18n';
import type { Key } from './i18n';
import type { Message, MessageEvent } from './types';

/**
 * The words a phrased row needs.
 *
 * The fold runs in Rust, and it ships a row with its `event` and an empty body:
 * the sentence is i18n and the clock is the reader's, so neither can be written
 * where the frame is parsed. This module is the other half — one function per
 * event kind, translated at call time, so a row written once reads Italian or
 * English depending on who is looking.
 *
 * An unknown kind returns `null` and the caller draws the sender alone: the wire
 * is additive-only, and inventing a sentence for a kind this build does not know
 * would put words in the server's mouth.
 */

/** A stamp as the clock of the reader says it, `''` when it is not a date. */
function stamp(value: unknown): string {
  const when = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(when) ? clockOf(when) : '';
}

/** One meta field as text, `''` when it is missing or not a string. */
function text(meta: Record<string, unknown>, key: string): string {
  const value = meta[key];
  return typeof value === 'string' ? value : '';
}

/** A count from meta, `0` when it is not one. */
function count(meta: Record<string, unknown>, key: string): number {
  const value = meta[key];
  return typeof value === 'number' ? value : 0;
}

/** One catalogue key per recovery step, so a step the server adds is not drawn. */
const STEP_KEY: Record<string, Key> = {
  identify: 'recover.step.identify',
  register: 'recover.step.register',
  nick: 'recover.step.nick',
  recover: 'recover.step.recover',
  release: 'recover.step.release',
};

const REASON_KEY: Record<string, Key> = {
  wrong_password: 'recover.reason.wrongPassword',
  nick_unavailable: 'recover.reason.nickUnavailable',
  services_declined: 'recover.reason.servicesDeclined',
  identify_unconfirmed: 'recover.reason.identifyUnconfirmed',
};

/**
 * Why a recovery step failed, in a sentence rather than a token.
 *
 * A token this build does not know is printed as itself: the wire is
 * additive-only, and saying «failed» over a word it cannot read would hide the
 * one fact the server bothered to send.
 */
function reasonLine(reason: string): string | null {
  if (reason === '') return null;
  const key = REASON_KEY[reason];
  return key === undefined ? reason : t(key);
}

/** What a row says, or `null` when this build has no sentence for its event. */
export function phrase(event: MessageEvent | undefined, windowName = ''): string | null {
  if (event === undefined) return null;
  const meta = event.meta ?? {};
  switch (event.kind) {
    case 'join_failed': {
      const numeric = text(meta, 'numeric');
      const reason = text(meta, 'reason') || t('live.refused');
      return t('live.joinFailed', {
        name: windowName,
        reason,
        numeric: numeric === '' ? '' : ` (${numeric})`,
      });
    }
    case 'kicked': {
      const reason = text(meta, 'reason');
      return t('live.kicked', {
        by: text(meta, 'by') || t('live.someone'),
        name: windowName,
        reason: reason === '' ? '' : `: ${reason}`,
      });
    }
    case 'window_invited':
      return t('live.invited', {
        inviter: text(meta, 'inviter') || t('live.someone'),
        name: windowName,
      });
    case 'peer_away':
      return t('live.peerAway', { peer: text(meta, 'peer'), message: text(meta, 'message') });
    case 'away':
      // Which side of the line the session is on, and nothing about why: the
      // reason is what the client sent.
      return text(meta, 'state') === 'away' ? t('live.awaySet') : t('live.awayBack');
    case 'e2e_dropped':
      return t('live.e2eDropped', {
        target: text(meta, 'target') || '?',
        msgid: text(meta, 'msgid'),
        reason: text(meta, 'reason'),
      });
    case 'umode':
      return t('live.umode', {
        modes: Array.isArray(meta.modes) ? meta.modes.map(String).join('') : '',
      });
    case 'server_reply':
      return t('live.serverReply', { source: text(meta, 'source') });
    case 'links_head':
      return t('live.linksHeading', {
        n: count(meta, 'count'),
        mask: text(meta, 'mask') || '*',
      });
    case 'links_row':
      return t('live.linksRow', {
        server: text(meta, 'server'),
        linked_to: text(meta, 'linked_to') || '—',
        hops: typeof meta.hopcount === 'number' ? String(meta.hopcount) : '—',
        description: text(meta, 'description'),
      });
    case 'links_empty':
      return t('live.linksEmpty');
    case 'mentions_head':
      return t('live.mentionsHeading', {
        from: stamp(meta.away_started_at),
        to: stamp(meta.away_ended_at),
        n: count(meta, 'count'),
      });
    case 'mentions_row':
      return t('live.mentionsRow', {
        where: text(meta, 'where'),
        sender: text(meta, 'sender'),
        body: text(meta, 'body') || t('live.mentionsNoBody'),
      });
    case 'mentions_truncated':
      return t('live.mentionsTruncated');
    case 'recover_progress': {
      const step = STEP_KEY[text(meta, 'step')];
      // A step this build does not know is not a row: the steps are the
      // server's, and a client that invented a sixth would draw a sequence it
      // cannot know.
      if (step === undefined) return null;
      const where = t(step);
      const status = text(meta, 'status');
      if (status === 'running') return t('recover.progress.running', { step: where });
      if (status === 'ok') return t('recover.progress.ok', { step: where });
      const why = reasonLine(text(meta, 'reason'));
      return why === null
        ? t('recover.progress.failedPlain', { step: where })
        : t('recover.progress.failed', { step: where, reason: why });
    }
    case 'recover_result': {
      if (text(meta, 'outcome') === 'succeeded') return t('recover.succeeded');
      const why = reasonLine(text(meta, 'reason'));
      return why === null ? t('recover.failedPlain') : t('recover.failed', { reason: why });
    }
    case 'e2e_sealed':
      // The archive keeps the cipher of an encrypted line: the plaintext exists on the
      // device that sent it, and it arrives as its own local row. This is what is said
      // while the two are apart — and it is hidden the moment they are paired.
      return t('rows.e2eSealed');
    default:
      // A row from history and a row from the socket are the same row, so the two
      // catalogues are one call: what `systemLine` knows (`join`, `kick`, `who`, the
      // lookup answers) is what a `/boot` row carries, and it is asked here instead of
      // at the call site so a language switch re-reads both through one function.
      return systemLine(event.kind, event.sender, meta);
  }
}

/**
 * A row from the Rust fold, ready to draw: the sentence filled in and the clock
 * read.
 *
 * The fold leaves both empty on purpose. `at` is data and `time` is how the
 * reader's language says it, so a row written on one device reads correctly on
 * another — and a reader who switches `time_format` gets the new format instead
 * of a clock frozen into a string.
 */
export function phrased(row: Message, windowName = ''): Message {
  const said = row.body === '' ? phrase(row.event, windowName) : null;
  const at = row.at ?? (row.event === undefined ? undefined : Date.now());
  return {
    ...row,
    ...(said === null ? {} : { body: said }),
    ...(at === undefined ? {} : { at, time: row.time === '' ? clockOf(at) : row.time }),
  };
}
