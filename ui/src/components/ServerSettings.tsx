import { useCallback, useEffect, useState } from 'react';
import { useT } from '../i18n';
import type { SettingsPush } from '../settingsPush';
import { serverSettings, setting } from '../api';
import { factsOf, sizeOf, spanOf } from '../serverFacts';
import type { Bundle, ServerFacts } from '../serverFacts';
import type { Key } from '../i18n';
import type { NetworkRef } from '../boot';
import { muteEntry, muteKey } from '../mute';
import './network.css';

interface Props {
  server: string;
  token: string;
  /** `/boot`'s id → slug pairs, so a mute can name the network it belongs to. */
  networks?: NetworkRef[];
  /**
   * A setting another device changed, pushed on the user topic (§4d/§4d-bis).
   * `null` inside it is a **value** there — «cleared», which is what the server
   * will use — so the pane draws it as the empty field it means rather than
   * keeping the last text it read.
   */
  push?: SettingsPush | null;
  /**
   * The operator's block, as `server_settings_changed` pushed it. The pane reads
   * the same block once on open (`GET /api/server-settings`), so a session that
   * joined before the push existed still shows the numbers the server keeps.
   */
  facts?: ServerFacts | null;
  /** `bundle_hash`: the front-end bundle the server serves, shown as a fact. */
  bundle?: Bundle | null;
}

/** The three words `ban-mask-form` accepts (`rest::BAN_MASK_FORMS`). */
const BAN_FORMS = ['nick', 'host', 'user_host'] as const;

/**
 * The auto-away grace period, as a ladder.
 *
 * One scalar carries three states (`null` = no preference, `0` = off, N
 * seconds), and the server accepts 1…86 400 — so a number box would offer two
 * ways to be wrong and a `422` to discover by hand.
 */
const DEBOUNCE_LADDER: { seconds: number | null; label: Key }[] = [
  { seconds: null, label: 'shell.server.away.default' },
  { seconds: 0, label: 'shell.server.away.off' },
  { seconds: 60, label: 'shell.server.away.minute' },
  { seconds: 300, label: 'shell.server.away.five' },
  { seconds: 900, label: 'shell.server.away.quarter' },
  { seconds: 3600, label: 'shell.server.away.hour' },
];

/**
 * The per-key settings grappa keeps for the bouncer itself.
 *
 * None of these change what this shell draws: they change what the **session**
 * does while nobody is looking — what it says when it leaves, whether it marks
 * you away and for how long, what mask a kickban builds, and which conversations
 * may push. They live on their own screen because a reader who opens «Il tuo
 * account» expects the server's behaviour, not the app's look.
 *
 * Every write answers the stored value and that answer is what the form draws:
 * a `200` with the old value is a server that did not take the write, and
 * showing the request instead would hide it.
 */
export function ServerSettings({
  server,
  token,
  networks,
  push = null,
  facts = null,
  bundle = null,
}: Props) {
  const tr = useT();
  const [banForm, setBanForm] = useState<string | null>(null);
  const [debounce, setDebounce] = useState<number | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [saved, setSaved] = useState<Key | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The three texts, as the server answered them (or `''` when cleared). */
  const [reason, setReason] = useState('');
  const [suffix, setSuffix] = useState('');
  const [part, setPart] = useState('');
  /** The notification map: five switches, one sound name, one mute map. */
  const [notify, setNotify] = useState<Record<string, unknown> | null>(null);
  /** The mute composer: a network from `/boot`, a target typed by hand. */
  const [muteNet, setMuteNet] = useState(() => networks?.[0]?.slug ?? '');
  const [muteTarget, setMuteTarget] = useState('');
  /** The operator's block, read on open and moved by the push. */
  const [own, setOwn] = useState<ServerFacts | null>(null);

  const load = useCallback(() => {
    void Promise.all([
      setting<{ ban_mask_form: string }>(server, token, 'ban_mask_form'),
      setting<{ auto_away_debounce_seconds: number | null }>(
        server,
        token,
        'auto_away_debounce',
      ),
      setting<{ auto_away_reason: string | null }>(server, token, 'auto_away_reason'),
      setting<{ away_nick_suffix: string | null }>(server, token, 'away_nick_suffix'),
      setting<{ quit_part_reason: string | null }>(server, token, 'quit_part_reason'),
      setting<{ notification_prefs: Record<string, unknown> }>(
        server,
        token,
        'notification_prefs',
      ),
    ])
      .then(([ban, away, why, nick, quitting, prefs]) => {
        setBanForm(ban.ban_mask_form);
        setDebounce(away.auto_away_debounce_seconds);
        setReason(why.auto_away_reason ?? '');
        setSuffix(nick.away_nick_suffix ?? '');
        setPart(quitting.quit_part_reason ?? '');
        setNotify(prefs.notification_prefs);
        setLoaded(true);
      })
      .catch((cause: unknown) => setError(String(cause)));
  }, [server, token]);

  // The operator's block is a read of its own: it is the server's behaviour, not
  // this account's, and it can be absent without any of the six keys above being
  // absent — so a refusal here is silence, not an error about the pane.
  useEffect(() => {
    void serverSettings(server, token)
      .then((reply) => setOwn(factsOf(reply)))
      .catch(() => setOwn(null));
  }, [server, token]);

  useEffect(() => {
    setError(null);
    setLoaded(false);
    load();
  }, [load]);

  // The push is a statement, not a diff: it says what the setting is now, and
  // `null` says «cleared» on purpose (§4d). It lands on the same state a read
  // would, so the next save sends the value the reader sees.
  useEffect(() => {
    if (push === null) return;
    switch (push.kind) {
      case 'auto_away_debounce':
        setDebounce(push.seconds);
        break;
      case 'auto_away_reason':
        setReason(push.reason ?? '');
        break;
      case 'quit_part_reason':
        setPart(push.reason ?? '');
        break;
      case 'away_nick_suffix':
        setSuffix(push.suffix ?? '');
        break;
    }
  }, [push]);

  const write = <T,>(label: Key, run: Promise<T>, settle: (answer: T) => void) => {
    setError(null);
    setSaved(null);
    void run
      .then((answer) => {
        settle(answer);
        setSaved(label);
      })
      .catch((cause: unknown) => setError(String(cause)));
  };

  if (error !== null && !loaded) {
    return <p className="settings-note">{error}</p>;
  }
  if (!loaded) return null;

  /**
   * The operator's block the pane draws: the push when one landed, the read when
   * none has yet. The push is the newer of the two by construction — it is the
   * server saying the block just moved — so it wins.
   */
  const shown = facts ?? own;

  /** The mute map, as the wire spells it: `key → {until: seconds|null}`. */
  const muted = (notify?.muted_targets ?? {}) as Record<string, { until?: number | null }>;

  const writeNotify = (next: Record<string, unknown>) => {
    write(
      'shell.server.saved',
      setting<{ notification_prefs: Record<string, unknown> }>(
        server,
        token,
        'notification_prefs',
        next,
      ),
      (answer) => setNotify(answer.notification_prefs),
    );
  };

  const toggle = (key: string) => {
    if (notify === null) return;
    writeNotify({ ...notify, [key]: !notify[key] });
  };

  return (
    <div className="server-settings">
      <h4 className="network-title">{tr('shell.server.leaving')}</h4>
      <label className="network-keep">
        <span>
          {tr('shell.server.part')}
          <span className="settings-note">{tr('shell.server.part.note')}</span>
        </span>
        <input
          type="text"
          value={part}
          onChange={(event) => setPart(event.target.value)}
          onBlur={() => {
            if (part === '') return;
            write(
              'shell.server.saved',
              setting<{ quit_part_reason: string | null }>(
                server,
                token,
                'quit_part_reason',
                part,
              ),
              (answer) => setPart(answer.quit_part_reason ?? ''),
            );
          }}
        />
      </label>

      <label className="network-keep">
        <span>
          {tr('shell.server.mask')}
          <span className="settings-note">{tr('shell.server.mask.note')}</span>
        </span>
        <select
          value={banForm ?? 'host'}
          onChange={(event) => {
            const wanted = event.target.value;
            write(
              'shell.server.saved',
              setting<{ ban_mask_form: string }>(server, token, 'ban_mask_form', wanted),
              (answer) => setBanForm(answer.ban_mask_form),
            );
          }}
        >
          {BAN_FORMS.map((form) => (
            <option key={form} value={form}>
              {tr(`shell.server.mask.${form}` as Key)}
            </option>
          ))}
        </select>
      </label>

      <h4 className="network-title">{tr('shell.server.away.title')}</h4>
      <label className="network-keep">
        <span>
          {tr('shell.server.away')}
          <span className="settings-note">{tr('shell.server.away.note')}</span>
        </span>
        <select
          value={debounce === null ? 'default' : String(debounce)}
          onChange={(event) => {
            const wanted =
              event.target.value === 'default' ? null : Number(event.target.value);
            write(
              'shell.server.saved',
              setting<{ auto_away_debounce_seconds: number | null }>(
                server,
                token,
                'auto_away_debounce',
                wanted,
              ),
              (answer) => setDebounce(answer.auto_away_debounce_seconds),
            );
          }}
        >
          {DEBOUNCE_LADDER.map((step) => (
            <option
              key={step.seconds === null ? 'default' : step.seconds}
              value={step.seconds === null ? 'default' : String(step.seconds)}
            >
              {tr(step.label)}
            </option>
          ))}
        </select>
      </label>

      <label className="network-keep">
        <span>
          {tr('shell.server.away.reason')}
          <span className="settings-note">{tr('shell.server.away.reason.note')}</span>
        </span>
        <input
          type="text"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          onBlur={() => {
            write(
              'shell.server.saved',
              setting<{ auto_away_reason: string | null }>(
                server,
                token,
                'auto_away_reason',
                reason === '' ? null : reason,
              ),
              (answer) => setReason(answer.auto_away_reason ?? ''),
            );
          }}
        />
      </label>

      <label className="network-keep">
        <span>
          {tr('shell.server.away.suffix')}
          <span className="settings-note">{tr('shell.server.away.suffix.note')}</span>
        </span>
        <input
          type="text"
          value={suffix}
          onChange={(event) => setSuffix(event.target.value)}
          onBlur={() => {
            write(
              'shell.server.saved',
              setting<{ away_nick_suffix: string | null }>(
                server,
                token,
                'away_nick_suffix',
                suffix === '' ? null : suffix,
              ),
              (answer) => setSuffix(answer.away_nick_suffix ?? ''),
            );
          }}
        />
      </label>

      <h4 className="network-title">{tr('shell.server.notify.title')}</h4>
      <p className="settings-note">{tr('shell.server.notify.note')}</p>
      {(
        [
          ['channel_messages_all', 'shell.server.notify.channels'],
          ['channel_mentions', 'shell.server.notify.mentions'],
          ['private_messages_all', 'shell.server.notify.dms'],
          ['presence_online', 'shell.server.notify.online'],
          ['presence_offline', 'shell.server.notify.offline'],
        ] as const
      ).map(([key, label]) => (
        <label className="network-keep" key={key}>
          <input
            type="checkbox"
            checked={notify?.[key] === true}
            onChange={() => toggle(key)}
          />
          <span>
            {tr(label)}
            <span className="settings-note">{tr(`${label}.note` as Key)}</span>
          </span>
        </label>
      ))}

      <p className="settings-note">{tr('shell.server.mute.note')}</p>
      <div className="server-mute-add">
        <select
          value={muteNet}
          onChange={(event) => setMuteNet(event.target.value)}
          aria-label={tr('shell.server.mute.network')}
        >
          {(networks ?? []).map((ref) => (
            <option key={ref.slug} value={ref.slug}>
              {ref.slug}
            </option>
          ))}
        </select>
        <input
          type="text"
          value={muteTarget}
          placeholder="#canale"
          aria-label={tr('shell.server.mute.target')}
          onChange={(event) => setMuteTarget(event.target.value)}
        />
        <button
          type="button"
          onClick={() => {
            if (notify === null || muteNet === '' || muteTarget === '') return;
            const next = {
              ...(notify.muted_targets as Record<string, unknown>),
              [muteKey(muteNet, muteTarget)]: muteEntry(null),
            };
            setMuteTarget('');
            writeNotify({ ...notify, muted_targets: next });
          }}
        >
          {tr('shell.server.mute.add')}
        </button>
      </div>
      {Object.keys(muted).length === 0 ? (
        <p className="settings-note">{tr('shell.server.mute.empty')}</p>
      ) : (
        <ul className="server-mutes">
          {Object.entries(muted).map(([key, entry]) => (
            <li key={key}>
              <code>{key}</code>
              <span className="settings-note">
                {entry.until == null
                  ? tr('shell.server.mute.forever')
                  : new Intl.DateTimeFormat(undefined, {
                      dateStyle: 'short',
                      timeStyle: 'short',
                    }).format(new Date(entry.until * 1000))}
              </span>
              <button
                type="button"
                onClick={() => {
                  if (notify === null) return;
                  const next = { ...(notify.muted_targets as Record<string, unknown>) };
                  delete next[key];
                  writeNotify({ ...notify, muted_targets: next });
                }}
              >
                {tr('shell.server.mute.remove')}
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="settings-note">{tr('shell.server.sound.note')}</p>
      <p className="settings-note">
        {String(notify?.notification_sound ?? '')} · {tr('shell.server.sound.carried')}
      </p>

      {/* What the server says about itself: the operator's numbers, in read-only
          form. A native client writes none of them — each has a door of its own —
          so the honest thing to do with them is show them and say where they
          come from. */}
      <h4 className="network-title">{tr('shell.server.facts.title')}</h4>
      <p className="settings-note">
        {bundle !== null && bundle.version !== ''
          ? tr('shell.server.facts.bundle', { version: bundle.version, hash: bundle.hash })
          : tr('shell.server.facts.bundleUnknown')}
      </p>
      {shown !== null && (
        <>
          <p className="settings-note">
            {shown.autoAwayDefault === null
              ? tr('shell.server.facts.awayNone')
              : tr('shell.server.facts.away', { span: spanOf(shown.autoAwayDefault) })}
          </p>
          {shown.upload !== null && (
            <ul className="settings-note">
              {(
                [
                  ['image', 'shell.server.facts.image'],
                  ['document', 'shell.server.facts.document'],
                  ['audio', 'shell.server.facts.audio'],
                  ['video', 'shell.server.facts.video'],
                ] as const
              ).map(([key, label]) => {
                const cap = shown.upload?.[key] ?? null;
                if (cap === null) return null;
                return (
                  <li key={key}>
                    {tr(label)}: {sizeOf(cap)}
                    {key === 'video' && shown.upload?.videoSeconds != null
                      ? ` · ${tr('shell.server.facts.videoSpan', { span: spanOf(shown.upload.videoSeconds) })}`
                      : ''}
                  </li>
                );
              })}
              {shown.upload.perUser !== null && (
                <li>
                  {tr('shell.server.facts.perUser')}: {sizeOf(shown.upload.perUser)}
                </li>
              )}
            </ul>
          )}
          {shown.hosts.length > 0 && (
            <p className="settings-note">
              {tr('shell.server.facts.hosts', { hosts: shown.hosts.join(', ') })}
            </p>
          )}
        </>
      )}

      {saved !== null && <span className="perform-saved">{tr(saved)}</span>}
      {error !== null && <p className="settings-note">{error}</p>}
    </div>
  );
}
