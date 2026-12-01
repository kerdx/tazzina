import { useEffect, useState } from 'react';
import { useT } from '../i18n';
import { displayPrefs, peerProfiles, probe, uploadConfirm, uploadTtl } from '../api';
import type { Key } from '../i18n';
import type { Probe } from '../api';
import { missingAt } from '../protocol';
import type { FeatureName } from '../protocol';
import {
  applyDisplayPrefs,
  dateFormatOf,
  setLivePrefs,
  timeFormatOf,
} from '../displayPrefs';
import type { DisplayPrefs } from '../displayPrefs';
import type { NetworkRef } from '../boot';
import type { SettingsPush } from '../settingsPush';
import type { Bundle, ServerFacts } from '../serverFacts';
import { ServerSettings } from './ServerSettings';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s networks, for the mute composer's network picker. */
  networks?: NetworkRef[];
  /**
   * The local half of `strip_formatting`, as a way to move it. The server's key
   * and this client's `display.format` are one decision with two keepers, so the
   * toggle writes both: leaving one behind is how the two drift and the next
   * session seeds the wrong way.
   */
  onStripLocal?: (strip: boolean) => void;
  /** A setting another device changed (§4d): the pane draws the value it pushed. */
  settingsPush?: SettingsPush | null;
  /** The operator's block, as the wire pushed it (or null before any push). */
  serverFacts?: ServerFacts | null;
  /** `bundle_hash`: the front-end bundle the server serves. */
  bundle?: Bundle | null;
}

/**
 * The three per-identity settings grappa keeps for us.
 *
 * They are not tazzina's own preferences (those live in `~/.config/tazzina/prefs.json`): these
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

export function PrefsPane({
  server,
  token,
  networks,
  onStripLocal,
  settingsPush,
  serverFacts = null,
  bundle = null,
}: Props) {
  const tr = useT();
  const [ttl, setTtl] = useState<number | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [profiles, setProfiles] = useState(false);
  const [look, setLook] = useState<DisplayPrefs | null>(null);
  const [persisted, setPersisted] = useState(false);
  const [info, setInfo] = useState<Probe | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<Key | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setError(null);
    setSaved(null);
    setLoaded(false);
    void Promise.all([
      uploadTtl(server, token),
      uploadConfirm(server, token),
      peerProfiles(server, token),
      displayPrefs(server, token),
      // The public config, which is what the gates compare against. Asked here
      // because this is the pane that says out loud what an older server cannot
      // do; a failure leaves the line out rather than inventing a version.
      probe(server).catch(() => null),
    ])
      .then(([ttlAnswer, confirmAnswer, profileAnswer, lookAnswer, probed]) => {
        setTtl(ttlAnswer.upload_ttl_seconds);
        setConfirm(confirmAnswer.upload_confirm_enabled);
        setProfiles(profileAnswer.show_peer_profiles);
        setLook(lookAnswer.display_prefs);
        setPersisted(lookAnswer.persisted);
        setInfo(probed);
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
      {info !== null && (
        <p className="settings-note">
          {tr('shell.prefs.server', {
            version: info.version,
            protocol: String(info.protocol),
            floor: String(info.floor),
          })}
          {missingAt(info.protocol).length > 0 && (
            <>
              {' '}
              {tr('shell.prefs.server.old', {
                features: missingAt(info.protocol)
                  .map((name: FeatureName) => tr(`shell.prefs.feature.${name}` as Key))
                  .join(', '),
              })}
            </>
          )}
        </p>
      )}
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

      {look !== null && (
        <>
          <p className="settings-note">{tr('shell.prefs.look.note')}</p>
          {/*
            Three switches, one shape: the write is a full-map PUT, so every
            toggle sends the map it read with the one key flipped. A client that
            sent only the key it changed would erase the other five — the ones
            this shell carries without drawing them (`displayPrefs.ts`).
          */}
          {(
            [
              ['bold', 'shell.prefs.look.bold', 'shell.prefs.look.bold.note'],
              ['nicks', 'shell.prefs.look.nicks', 'shell.prefs.look.nicks.note'],
            ] as const
          ).map(([which, label, note]) => {
            const checked = which === 'bold' ? look.bold_mentions : look.colored_nicklist;
            const next: DisplayPrefs =
              which === 'bold'
                ? { ...look, bold_mentions: !checked }
                : { ...look, colored_nicklist: !checked };
            return (
              <label className="network-keep" key={which}>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() =>
                    write('shell.prefs.look.saved', displayPrefs(server, token, next), (answer) => {
                      setLook(answer.display_prefs);
                      setPersisted(answer.persisted);
                      // The two flags are document attributes, so the write is
                      // visible before the next row lands — no reload, no prop
                      // drilled through five components.
                      applyDisplayPrefs(document.documentElement, answer.display_prefs);
                    })
                  }
                />
                <span>
                  {tr(label)}
                  <span className="settings-note">{tr(note)}</span>
                </span>
              </label>
            );
          })}
          {/* The two closed sets, as selects: the server spells the options
              (`@display_time_formats` / `@display_date_formats`), and a free
              text box would offer a value the changeset answers `422` to. */}
          <label className="network-keep">
            <span>
              {tr('shell.prefs.look.time')}
              <span className="settings-note">{tr('shell.prefs.look.time.note')}</span>
            </span>
            <select
              value={timeFormatOf(look.time_format)}
              onChange={(event) => {
                const next: DisplayPrefs = { ...look, time_format: event.target.value };
                write('shell.prefs.look.saved', displayPrefs(server, token, next), (answer) => {
                  setLook(answer.display_prefs);
                  setPersisted(answer.persisted);
                  setLivePrefs(answer.display_prefs);
                  applyDisplayPrefs(document.documentElement, answer.display_prefs);
                });
              }}
            >
              <option value="hms">{tr('shell.prefs.look.time.hms')}</option>
              <option value="hm">{tr('shell.prefs.look.time.hm')}</option>
            </select>
          </label>

          <label className="network-keep">
            <span>
              {tr('shell.prefs.look.date')}
              <span className="settings-note">{tr('shell.prefs.look.date.note')}</span>
            </span>
            <select
              value={dateFormatOf(look.date_format)}
              onChange={(event) => {
                const next: DisplayPrefs = { ...look, date_format: event.target.value };
                write('shell.prefs.look.saved', displayPrefs(server, token, next), (answer) => {
                  setLook(answer.display_prefs);
                  setPersisted(answer.persisted);
                  setLivePrefs(answer.display_prefs);
                  applyDisplayPrefs(document.documentElement, answer.display_prefs);
                });
              }}
            >
              <option value="auto">{tr('shell.prefs.look.date.auto')}</option>
              <option value="dmy">{tr('shell.prefs.look.date.dmy')}</option>
              <option value="mdy">{tr('shell.prefs.look.date.mdy')}</option>
              <option value="ymd">{tr('shell.prefs.look.date.ymd')}</option>
            </select>
          </label>

          <label className="network-keep">
            <input
              type="checkbox"
              checked={look.show_event_badge}
              onChange={() => {
                const next: DisplayPrefs = { ...look, show_event_badge: !look.show_event_badge };
                write('shell.prefs.look.saved', displayPrefs(server, token, next), (answer) => {
                  setLook(answer.display_prefs);
                  setPersisted(answer.persisted);
                  setLivePrefs(answer.display_prefs);
                  applyDisplayPrefs(document.documentElement, answer.display_prefs);
                });
              }}
            />
            <span>
              {tr('shell.prefs.look.events')}
              <span className="settings-note">{tr('shell.prefs.look.events.note')}</span>
            </span>
          </label>

          <label className="network-keep">
            <input
              type="checkbox"
              checked={look.strip_formatting}
              onChange={() => {
                const strip = !look.strip_formatting;
                const next: DisplayPrefs = { ...look, strip_formatting: strip };
                write('shell.prefs.look.saved', displayPrefs(server, token, next), (answer) => {
                  setLook(answer.display_prefs);
                  setPersisted(answer.persisted);
                  setLivePrefs(answer.display_prefs);
                  applyDisplayPrefs(document.documentElement, answer.display_prefs);
                });
                // Both homes, in the same click: the thread reads the local one,
                // and a write that left it behind would look like it did nothing.
                onStripLocal?.(strip);
              }}
            />
            <span>
              {tr('shell.prefs.look.strip')}
              <span className="settings-note">{tr('shell.prefs.look.strip.note')}</span>
            </span>
          </label>

          <p className="settings-note">
            {persisted ? tr('shell.prefs.look.saved.once') : tr('shell.prefs.look.never')}
          </p>
        </>
      )}

      {/* The server's own behaviour — leave message, away, ban mask, push rules
          — is a different screen from the app's look, and it is the one place a
          reader can reach it. */}
      <h4 className="network-title">{tr('shell.server.notify.title')}</h4>
      <ServerSettings
        server={server}
        token={token}
        networks={networks}
        push={settingsPush ?? null}
        facts={serverFacts}
        bundle={bundle}
      />

      {saved !== null && <span className="perform-saved">{tr(saved)}</span>}
    </div>
  );
}
