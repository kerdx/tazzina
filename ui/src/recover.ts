import { t } from './i18n';
import type { Key } from './i18n';

/**
 * Ghost recovery (`recover`, #581).
 *
 * The ask is one verb — `recover {network_id}` — and it acks at once. What
 * actually happens (IDENTIFY → `+r` → NICK → RECOVER/RELEASE → NICK) arrives
 * later as `recover_progress` rows and one terminal `recover_result`, both on
 * the **user** topic and both naming the network by **slug**:
 *
 *   `recover_progress` = `{kind, network, step, status, reason | null}`
 *   `recover_result`   = `{kind, network, outcome, reason | null}`
 *
 * `step` ∈ identify · register · nick · recover · release, `status` ∈ running ·
 * ok · failed, `outcome` ∈ succeeded · failed, `reason` ∈ wrong_password ·
 * nick_unavailable · services_declined · identify_unconfirmed — `nil` on
 * everything that did not fail.
 *
 * This module is the copy and only the copy: the steps are the server's, and a
 * client that invented a sixth would be drawing a sequence it cannot know.
 */

export const STEPS = ['identify', 'register', 'nick', 'recover', 'release'] as const;
export type Step = (typeof STEPS)[number];
export type Status = 'running' | 'ok' | 'failed';

/** One catalogue key per step, so a name the server adds is simply not drawn. */
const STEP_KEY: Record<Step, Key> = {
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
 * Why it failed, in a sentence rather than a token.
 *
 * A token this build does not know is printed as itself: the wire is
 * additive-only, and a client that said «failed» over a word it cannot read
 * would hide the one fact the server bothered to send.
 */
export function reasonLine(reason: unknown): string | null {
  if (typeof reason !== 'string' || reason === '') return null;
  const key = REASON_KEY[reason];
  return key === undefined ? reason : t(key);
}

function stepOf(value: unknown): Step | null {
  return typeof value === 'string' && (STEPS as readonly string[]).includes(value)
    ? (value as Step)
    : null;
}

function statusOf(value: unknown): Status | null {
  return value === 'running' || value === 'ok' || value === 'failed' ? value : null;
}

/** One progress row, or `null` when the frame is not one this build can read. */
export function progressLine(payload: Record<string, unknown> | null): string | null {
  if (payload === null || payload.kind !== 'recover_progress') return null;
  const step = stepOf(payload.step);
  const status = statusOf(payload.status);
  if (step === null || status === null) return null;
  const where = t(STEP_KEY[step]);
  if (status === 'running') return t('recover.progress.running', { step: where });
  if (status === 'ok') return t('recover.progress.ok', { step: where });
  const why = reasonLine(payload.reason);
  return why === null
    ? t('recover.progress.failedPlain', { step: where })
    : t('recover.progress.failed', { step: where, reason: why });
}

/** The terminal row: the outcome, and why when it did not succeed. */
export function resultLine(payload: Record<string, unknown> | null): string | null {
  if (payload === null || payload.kind !== 'recover_result') return null;
  if (payload.outcome === 'succeeded') return t('recover.succeeded');
  if (payload.outcome !== 'failed') return null;
  const why = reasonLine(payload.reason);
  return why === null ? t('recover.failedPlain') : t('recover.failed', { reason: why });
}
