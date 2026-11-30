import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { peerProfiles, uploadConfirm, uploadTtl } from '../api';
import type { Key } from '../i18n';
import './network.css';

interface Props {
  server: string;
  token: string;
}

/**
 * The three per-identity settings grappa keeps for us.
 *
 * They are not tazzina's own preferences (those live in `localStorage`): these
 * are **server state**, read when the page opens and written one at a time, and
 * each answer is the stored value — never an echo of what was asked. Two of them
 * are switches with a consequence the screen has to say out loud, because neither
 * takes effect instantly: the peer-profile opt-in waits for the session's next
 * respawn, the upload confirm is read at the next upload.
 *
 * The TTL is a **ladder, not a number box**: `null` is a real value («the host's
 * default») and `0` is a `422`, so offering free text would offer two ways to be
 * wrong.
 */
const TTL_LADDER: { seconds: number | null; label: Key }[] = [
  { seconds: null, label: 'shell.prefs.ttl.default' },
  { seconds: 3600, label: 'shell.prefs.ttl.hour' },
  { seconds: 86_400, label: 'shell.prefs.ttl.day' },
  { seconds: 604_800, label: 'shell.prefs.ttl.week' },
  { seconds: 2_592_000, label: 'shell.prefs.ttl.month' },
];

export function PrefsPane({ server, token }: Props) {
  const tr = useT();
  const [ttl, setTtl] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [profiles, setProfiles] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<Key | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setSaved(null);
    setLoaded(false);
    void Promise.all([uploadTtl(server, token), uploadConfirm(server, token), peerProfiles(server, token)])
      .then(([ttlAnswer, confirmAnswer, profileAnswer]) => {
        setTtl(ttlAnswer.upload_ttl_seconds);
        setConfirm(confirmAnswer.upload_confirm_enabled);
        setProfiles(profileAnswer.show_peer_profiles);
        setLoaded(true);
      })
      .catch((why: unknown) => setError(String(why)));
  }, [server, token]);

  const write = <T,>(label: Key, run: Promise<T>, settle: (answer: T) => void) => {
    setError(null);
    setSaved(null);
    void run
      .then((answer) => {
        settle(answer);
        setSaved(label);
      })
      .catch((why: unknown) => setError(String(why)));
  };

  if (error !== null) {
    return <p className="settings-error">{tr('shell.network.refused', { reason: error })}</p>;
  }
  if (!loaded) return <p className="settings-note">{tr('shell.prefs.loading')}</p>;

  return (
    <div className="prefs-pane">
      <label className="network-field">
        <span>{tr('shell.prefs.ttl')}</span>
        <select
          value={ttl === null ? 'default' : String(ttl)}
          aria-label={tr('shell.prefs.ttl')}
          onChange={(event) => {
            const pick = TTL_LADDER.find((step) => String(step.seconds) === event.target.value);
            const seconds = pick === undefined ? null : pick.seconds;
            write(
              'shell.prefs.ttl.saved',
              uploadTtl(server, token, seconds),
              (answer) => setTtl(answer.upload_ttl_seconds),
            );
          }}
        >
          {TTL_LADDER.map((step) => (
            <option key={String(step.seconds)} value={String(step.seconds)}>
              {tr(step.label)}
            </option>
          ))}
        </select>
      </label>
      <p className="settings-note">{tr('shell.prefs.ttl.note')}</p>

      <label className="network-keep">
        <input
          type="checkbox"
          checked={confirm}
          onChange={(event) =>
            write(
              'shell.prefs.confirm.saved',
              uploadConfirm(server, token, event.target.checked),
              (answer) => setConfirm(answer.upload_confirm_enabled),
            )
          }
        />
        <span>
          {tr('shell.prefs.confirm')}
          <span className="settings-note">{tr('shell.prefs.confirm.note')}</span>
        </span>
      </label>

      <label className="network-keep">
        <input
          type="checkbox"
          checked={profiles}
          onChange={(event) =>
            write(
              'shell.prefs.peer.saved',
              peerProfiles(server, token, event.target.checked),
              (answer) => setProfiles(answer.show_peer_profiles),
            )
          }
        />
        <span>
          {tr('shell.prefs.peer')}
          <span className="settings-note">{tr('shell.prefs.peer.note')}</span>
        </span>
      </label>

      {saved !== null && <span className="perform-saved">{tr(saved)}</span>}
    </div>
  );
}
