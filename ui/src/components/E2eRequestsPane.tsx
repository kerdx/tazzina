import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import {
  e2eRequestAccept,
  e2eRequestAsk,
  e2eRequestDismiss,
  e2eRequestRefuse,
  e2eRequests as fetchRequests,
} from '../api';
import type { E2eDevice } from '../api';
import { lapsed, targetProblem } from '../e2eRequests';
import type { ConsentRow } from '../e2eRequests';
import { explain } from '../doorError';
import type { Explanation } from '../doorError';
import { sendableDevices } from '../e2eDevices';

interface Props {
  server: string;
  token: string;
  /** The network slug: the table is per network. */
  network: string;
  /** The devices this account has here; `from` has to be one of their `did`s. */
  devices: E2eDevice[];
  /**
   * The keys the signed list names, or `undefined` when that read did not say.
   *
   * A consent line comes from a **listed** device, and `GET …/e2e/devices` answers the
   * registered ones — listed or not. Offering a device the list does not name is a `422
   * unknown_device` the picker exists to prevent, so the two answers are crossed here
   * (`sendableDevices`). `undefined` is a list we could not read, and nothing is filtered
   * away on a gap in what we know.
   */
  listed?: string[];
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
export function E2eRequestsPane({ server, token, network, devices, listed, reloadKey }: Props) {
  const tr = useT();
  const [rows, setRows] = useState<ConsentRow[] | null>(null);
  /**
   * The sentence to draw under the table, and the transport's own words for its title.
   *
   * A refusal is put into words once, here, where `doorError::explain` can be asked:
   * a raw `String(why)` in this paragraph would be a JSON blob inside an Italian card.
   */
  const [error, setError] = useState<Explanation | null>(null);
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState('');
  const [from, setFrom] = useState('');

  const sendable = sendableDevices(devices, listed).filter(
    (device): device is E2eDevice & { did: string } =>
      typeof device.did === 'string' && device.did.length > 0,
  );

  // The first sendable device is the default sender; a reader who has several picks
  // another. When there are none, `from` stays empty and only refuse is offered.
  useEffect(() => {
    if (sendable.length === 0) {
      setFrom('');
      return;
    }
    setFrom((current) =>
      sendable.some((device) => device.did === current) ? current : sendable[0].did,
    );
  }, [devices, listed]);

  const load = useCallback(() => {
    if (network === '') return;
    void fetchRequests(server, token, network)
      // The rows arrive ordered and read (`e2e_lines::with_consent`): `rank`, `stateKey`,
      // `actions`, and an `expired` object on every row whose state can lapse.
      .then((answer) => setRows(answer.requests as ConsentRow[]))
      .catch((why: unknown) => setError(explain(why, server, tr, 'token')));
  }, [server, token, network, tr]);

  useEffect(() => {
    load();
  }, [load, reloadKey]);

  /** Every write re-reads the table: the state machine lives on the server. */
  const write = (run: Promise<unknown>) => {
    setBusy(true);
    setError(null);
    void run
      .then(() => load())
      .catch((why: unknown) => setError(explain(why, server, tr, 'token')))
      .finally(() => setBusy(false));
  };

  const ask = () => {
    const problem = targetProblem(target);
    if (problem !== null || from === '') {
      setError({
        text:
          problem === 'line'
            ? tr('shell.e2e.request.badTargetLine')
            : tr('shell.e2e.request.badTarget'),
      });
      return;
    }
    // The payload (`{"v":2}`) is the door's default: the pane does not keep a second
    // copy of what a consent line carries.
    write(e2eRequestAsk(server, token, network, target.trim(), from));
    setTarget('');
  };

  if (rows === null) {
    return error === null ? null : (
      <p className="settings-note" title={error.detail}>
        {error.text}
      </p>
    );
  }

  const now = Date.now();
  // The order is the crate's, and so is everything a row *means*: what is left here is
  // the clock. A row that grappa stops listing once its deadline passes is hidden — the
  // `expired` object says so — while an own asking, which never lapses, still shows.
  const shown = rows.filter(
    (row) => !(row.expired !== undefined && row.expired.hidden && lapsed(row, now)),
  );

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
        {sendable.length > 1 && (
          <label className="field">
            <span className="field-label">{tr('shell.e2e.request.from')}</span>
            <select value={from} onChange={(event) => setFrom(event.target.value)}>
              {sendable.map((device) => (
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
          disabled={busy || sendable.length === 0}
        >
          {tr('shell.e2e.request.ask')}
        </button>
      </div>
      {sendable.length === 0 && (
        <p className="settings-note">{tr('shell.e2e.request.noDevice')}</p>
      )}

      {shown.length === 0 ? (
        <p className="settings-note">{tr('shell.e2e.request.empty')}</p>
      ) : (
        <ul className="e2e-request-list">
          {shown.map((row) => {
            // One comparison on the reader's own clock, then two lookups: past the
            // deadline a row reads as its `expired` object says, before it as the wire
            // said. A row with no `expired` cannot lapse.
            const { expired } = row;
            const late = expired !== undefined && lapsed(row, now);
            const state = late ? expired.state : row.state;
            const can = late ? expired.actions : row.actions;
            const key = late ? expired.key : row.stateKey;
            // The deadline is the reader's own clock (`lapsed`), so a row this pane calls
            // `expired` may still be `outgoing` on the server — where a `DELETE` with no
            // body is a dismissal and not the `CANCEL` that tells the peer. The wire's
            // own word decides whether a device signs the line, never the clock.
            const withdrawal = row.state === 'outgoing' ? from : undefined;
            return (
              <li key={row.id} className={`e2e-request is-${state}`}>
                <span className="e2e-request-peer">
                  {row.peer}
                  <span className="settings-note">
                    {key === null ? state : tr(key as Key)}
                    {row.expires_at ? ` · ${tr('shell.e2e.request.until', { at: row.expires_at })}` : ''}
                  </span>
                </span>
                <span className="e2e-request-actions">
                  {can.accept && (
                    <button
                      type="button"
                      className="theme-copy"
                      disabled={busy || from === ''}
                      onClick={() => write(e2eRequestAccept(server, token, network, row.id, from))}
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
                        write(e2eRequestDismiss(server, token, network, row.id, withdrawal))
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
                      onClick={() =>
                        write(e2eRequestDismiss(server, token, network, row.id, withdrawal))
                      }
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
      {error !== null && (
        <p className="settings-note" title={error.detail}>
          {error.text}
        </p>
      )}
    </div>
  );
}
