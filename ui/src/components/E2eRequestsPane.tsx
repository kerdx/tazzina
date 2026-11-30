import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import {
  e2eRequestAccept,
  e2eRequestAsk,
  e2eRequestDismiss,
  e2eRequestRefuse,
  e2eRequests as fetchRequests,
} from '../api';
import type { E2eDevice, E2eRequest } from '../api';
import {
  CONSENT_PAYLOAD,
  actionsOf,
  ordered,
  stateKeyOf,
  stateOf,
  targetProblem,
} from '../e2eRequests';

interface Props {
  server: string;
  token: string;
  /** The network slug: the table is per network. */
  network: string;
  /** The devices this account has here; `from` has to be one of their `did`s. */
  devices: E2eDevice[];
  /**
   * Bumped by `e2e_request`/`e2e_request_gone`. The table is a REST read and the
   * frames are not replayed, so a change another device made (or a peer's) is
   * noticed here and nowhere else: the pane re-reads rather than the fold growing
   * a second copy of the server's own state machine.
   */
  reloadKey?: number;
}

/**
 * Consent, not trust: the table of who would like to talk encrypted with this
 * account, and of who this account asked (`CLIENT_PROTOCOL.md` §4i).
 *
 * Accepting says the user is willing to talk encrypted with that nick — the keys
 * still travel the ordinary way, and are pinned and checked as any key is. That is
 * why nothing here fetches a key or claims anything: the row is a request, and the
 * answer is a line.
 *
 * A consent line comes from a **listed device**, so `from` is chosen from the
 * devices above and the pane refuses to guess: an accept without one is a `400`,
 * and the point of the picker is that the reader never sees it. A refuse needs no
 * device at all — grappa sends it from `*`, for the user — which is why it is the
 * one answer offered when this account has no device here.
 */
export function E2eRequestsPane({ server, token, network, devices, reloadKey }: Props) {
  const tr = useT();
  const [rows, setRows] = useState<E2eRequest[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState('');
  const [from, setFrom] = useState('');

  const listed = devices.filter(
    (device): device is E2eDevice & { did: string } =>
      typeof device.did === 'string' && device.did.length > 0,
  );

  // The first listed device is the default sender; a reader who has several picks
  // another. When there are none, `from` stays empty and only refuse is offered.
  useEffect(() => {
    if (listed.length === 0) {
      setFrom('');
      return;
    }
    setFrom((current) =>
      listed.some((device) => device.did === current) ? current : listed[0].did,
    );
  }, [devices]);

  const load = useCallback(() => {
    if (network === '') return;
    void fetchRequests(server, token, network)
      .then((answer) => setRows(answer.requests))
      .catch((why: unknown) => setError(String(why)));
  }, [server, token, network]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  /** Every write re-reads the table: the state machine lives on the server. */
  const write = (run: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void run
      .then(() => load())
      .catch((why: unknown) => setError(String(why)))
      .finally(() => setBusy(false));
  };

  const ask = () => {
    const problem = targetProblem(target);
    if (problem !== null || from === '') {
      setError(
        problem === 'line'
          ? tr('shell.e2e.request.badTargetLine')
          : tr('shell.e2e.request.badTarget'),
      );
      return;
    }
    write(e2eRequestAsk(server, token, network, target.trim(), from, CONSENT_PAYLOAD));
    setTarget('');
  };

  if (rows === null) {
    return error === null ? null : <p className="settings-note">{error}</p>;
  }

  const now = Date.now();
  const shown = ordered(rows, now);

  return (
    <div className="e2e-requests">
      <p className="settings-note">{tr('shell.e2e.request.note')}</p>

      <div className="e2e-ask">
        <label className="field">
          <span className="field-label">{tr('shell.e2e.request.target')}</span>
          <input
            value={target}
            onChange={(event) => setTarget(event.target.value)}
            placeholder={tr('shell.e2e.request.targetPlaceholder')}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        {listed.length > 1 && (
          <label className="field">
            <span className="field-label">{tr('shell.e2e.request.from')}</span>
            <select value={from} onChange={(event) => setFrom(event.target.value)}>
              {listed.map((device) => (
                <option key={device.did} value={device.did}>
                  {device.did}
                </option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={ask}
          disabled={busy || listed.length === 0}
        >
          {tr('shell.e2e.request.ask')}
        </button>
      </div>
      {listed.length === 0 && (
        <p className="settings-note">{tr('shell.e2e.request.noDevice')}</p>
      )}

      {shown.length === 0 ? (
        <p className="settings-note">{tr('shell.e2e.request.empty')}</p>
      ) : (
        <ul className="e2e-request-list">
          {shown.map((row) => {
            const state = stateOf(row, now);
            const can = actionsOf(row, now);
            return (
              <li key={row.id} className={`e2e-request is-${state}`}>
                <span className="e2e-request-peer">
                  {row.peer}
                  <span className="settings-note">
                    {(() => {
                      const key = stateKeyOf(state);
                      return key === null ? state : tr(key);
                    })()}
                    {row.expires_at ? ` · ${tr('shell.e2e.request.until', { at: row.expires_at })}` : ''}
                  </span>
                </span>
                <span className="e2e-request-actions">
                  {can.accept && (
                    <button
                      type="button"
                      className="theme-copy"
                      disabled={busy || from === ''}
                      onClick={() =>
                        write(
                          e2eRequestAccept(server, token, network, row.id, from, CONSENT_PAYLOAD),
                        )
                      }
                    >
                      {tr('shell.e2e.request.accept')}
                    </button>
                  )}
                  {can.refuse && (
                    <button
                      type="button"
                      className="theme-copy"
                      disabled={busy}
                      onClick={() => write(e2eRequestRefuse(server, token, network, row.id))}
                    >
                      {tr('shell.e2e.request.refuse')}
                    </button>
                  )}
                  {/* A live dismissal of an own asking is a CANCEL — a line to the
                      peer, so it needs the device; it says so in the label instead
                      of failing with a 400 nobody can read. */}
                  {can.cancel && (
                    <button
                      type="button"
                      className="theme-copy"
                      disabled={busy || from === ''}
                      onClick={() =>
                        write(
                          e2eRequestDismiss(server, token, network, row.id, from, CONSENT_PAYLOAD),
                        )
                      }
                    >
                      {tr('shell.e2e.request.cancel')}
                    </button>
                  )}
                  {can.dismiss && (
                    <button
                      type="button"
                      className="theme-copy"
                      disabled={busy}
                      onClick={() => write(e2eRequestDismiss(server, token, network, row.id))}
                    >
                      {tr('shell.e2e.request.dismiss')}
                    </button>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {error !== null && <p className="settings-note">{error}</p>}
    </div>
  );
}
