import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import { storage } from '../storage';
import {
  pushDevices as fetchDevices,
  pushDeviceForget,
  pushDeviceRename,
  pushRegister,
  vapidPublicKey,
} from '../api';
import type { PushDevice } from '../api';
import { deviceName, rosterOrder } from '../pushDevices';
import { browserPushDeps, subscribeThisDevice } from '../pushSubscribe';
import { CloseIcon } from './Icons';

/**
 * Where this device's last endpoint is remembered, so a re-subscribe can supersede
 * it: the push service hands back the same endpoint for the same browser profile,
 * and the row it replaces is a ghost the server prunes atomically (#181).
 */
const ENDPOINT_KEY = 'tazzina.push.endpoint';

interface Props {
  server: string;
  token: string;
}

/**
 * The account's push devices.
 *
 * A roster, not a switch: what a browser registers is a subscription with an
 * endpoint and a keypair, and a client cannot invent one — so this screen shows
 * what other devices have registered, renames a row and forgets one. Registering
 * belongs to whatever has a `PushManager`; forgetting is the half that stops the
 * notifications, and the copy says so because the browser is never told.
 *
 * Two devices pushing into one window is the point of a list: the same account on
 * a phone and a laptop is two rows, and a row that is gone from here cannot be
 * resurrected by the phone itself.
 */
export function PushDevicesPane({ server, token }: Props) {
  const tr = useT();
  const [devices, setDevices] = useState<PushDevice[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  /** Why the last opt-in did not happen, in the reader's words. */
  const [optIn, setOptIn] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const load = useCallback(() => {
    void fetchDevices(server, token)
      .then((answer) => setDevices(rosterOrder(answer.subscriptions ?? [])))
      .catch((why: unknown) => setError(String(why)));
  }, [server, token]);

  useEffect(() => {
    load();
  }, [load]);

  const rename = (id: PushDevice['id'], label: string | null) => {
    setError(null);
    void pushDeviceRename(server, token, id, label)
      .then(() => {
        setEditing(null);
        load();
      })
      .catch((why: unknown) => setError(String(why)));
  };

  const forget = (id: PushDevice['id']) => {
    setError(null);
    void pushDeviceForget(server, token, id)
      .then(() => load())
      .catch((why: unknown) => setError(String(why)));
  };

  // What this shell would need to opt this device in, or null when it cannot push
  // at all: the answer is the same for a missing `PushManager`, a missing
  // service worker and a plain-HTTP origin.
  const deps = browserPushDeps({
    vapidKey: () => vapidPublicKey(server).then((answer) => answer.public_key),
    send: async (keys) => {
      const supersedes = storage.getItem(ENDPOINT_KEY);
      await pushRegister(server, token, keys, supersedes === keys.endpoint ? null : supersedes);
      storage.setItem(ENDPOINT_KEY, keys.endpoint);
    },
  });

  const optInNow = () => {
    if (deps === null) return;
    setOptIn(null);
    setWorking(true);
    void subscribeThisDevice(deps)
      .then((result) => {
        if (result.ok) {
          load();
          return;
        }
        setOptIn(
          result.reason === 'denied'
            ? tr('shell.push.denied')
            : tr('shell.push.failed', { why: result.detail }),
        );
      })
      .finally(() => setWorking(false));
  };

  return (
    <div className="watch-lists">
      {deps !== null && (
        <div className="perform-actions">
          <button type="button" className="perform-save" disabled={working} onClick={optInNow}>
            {working ? tr('shell.push.working') : tr('shell.push.optIn')}
          </button>
        </div>
      )}
      {optIn !== null && <p className="settings-note">{optIn}</p>}
      {devices === null ? (
        <p className="settings-note">{error ?? tr('shell.push.reading')}</p>
      ) : devices.length === 0 ? (
        <p className="settings-note">{tr('shell.push.empty')}</p>
      ) : (
        <ul className="watch-rows">
          {devices.map((device) => {
            const key = String(device.id);
            const name = deviceName(device);
            return (
              <li key={key} className="watch-row">
                {editing === key ? (
                  <form
                    className="ignore-add"
                    onSubmit={(event) => {
                      event.preventDefault();
                      rename(device.id, draft.trim() === '' ? null : draft.trim());
                    }}
                  >
                    <input
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      aria-label={tr('shell.push.label')}
                      placeholder={tr('shell.push.label')}
                      spellCheck={false}
                      autoComplete="off"
                    />
                    <button type="submit" className="perform-save">
                      {tr('shell.push.save')}
                    </button>
                  </form>
                ) : (
                  <>
                    <span className="truncate">
                      {name === '' ? tr('shell.push.unnamed') : name}
                      <span className="settings-note">
                        {device.provider === 'unifiedpush'
                          ? tr('shell.push.viaUnified')
                          : tr('shell.push.viaWeb')}
                        {device.last_used_at
                          ? ` · ${tr('shell.push.lastUsed', { at: device.last_used_at })}`
                          : ` · ${tr('shell.push.neverUsed')}`}
                      </span>
                    </span>
                    <button
                      type="button"
                      className="watch-remove"
                      aria-label={tr('shell.push.rename')}
                      title={tr('shell.push.rename')}
                      onClick={() => {
                        setEditing(key);
                        setDraft(device.label ?? '');
                      }}
                    >
                      {tr('shell.push.renameShort')}
                    </button>
                    <button
                      type="button"
                      className="watch-remove"
                      aria-label={tr('shell.push.forget')}
                      title={tr('shell.push.forget')}
                      onClick={() => forget(device.id)}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </>
                )}
              </li>
            );
          })}
        </ul>
      )}

      {error !== null && devices !== null && <p className="settings-note">{error}</p>}
    </div>
  );
}
