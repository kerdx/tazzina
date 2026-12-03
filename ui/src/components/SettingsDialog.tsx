import { useEffect, useMemo, useRef, useState } from 'react';
import { awayKey, filterPreferences, usesMenu } from '../preferences';
import type { Preference, PreferenceChoice, PreferenceGroupId, Values } from '../preferences';
import type { SettingsPush } from '../settingsPush';
import type { Bundle, ServerFacts } from '../serverFacts';
import { useT } from '../i18n';
import type { Key } from '../i18n';
import { LANGUAGE_LABELS } from '../preferencesCopy';
import { SETTING_ICONS } from './settingIcons';
import { ServerBook } from './ServerBook';
import { ChevronDownIcon } from './Icons';
import { ThemeSwatch } from './ThemeSwatch';
import { ThemeGallery } from './ThemeGallery';
import { Watchlist } from './Watchlist';
import { HighlightList } from './HighlightList';
import { DccAutoAcceptPane } from './DccAutoAcceptPane';
import { E2eDevicesPane } from './E2eDevicesPane';
import { PushDevicesPane } from './PushDevicesPane';
import { CredentialsPane } from './CredentialsPane';
import { IgnoreList } from './IgnoreList';
import { AliasList } from './AliasList';
import { PerformList } from './PerformList';
import { NetworkPane } from './NetworkPane';
import { PrefsPane } from './PrefsPane';
import { VhostList } from './VhostList';
import { themeMeta } from '../theme';
import type { Theme } from '../theme';
import type { WatchState } from '../watch';
import type { NetworkRef } from '../boot';

interface Props {
  values: Values;
  onChange: (id: Preference['id'], value: string | boolean) => void;
  onClose: () => void;
  /**
   * The watch list, absent until there is a session: the door opens the same
   * screen, and there is nothing to watch before a login.
   */
  watch?: WatchState;
  /** `/boot`'s id → slug pairs, so the watch page can name a network. */
  watchNetworks?: NetworkRef[];
  /** Add (watching=false) or remove (watching=true) a nick, by network slug. */
  onWatchSet?: (network: string, nick: string, watching: boolean) => void;
  /**
   * The keyword highlights, `null` until the server has answered once: not an
   * empty list, because "none yet" and "not asked" are different screens.
   */
  highlights?: string[] | null;
  /** Why the last highlight write was refused, in the server's own words. */
  highlightsError?: string | null;
  /** Add (watching=false) or remove (watching=true) a highlight word. */
  onHighlightSet?: (pattern: string, watching: boolean) => void;
  /**
   * The command aliases of the identity, and the way back: the settings screen
   * writes them over REST, and the composer expands with what came back, so the
   * two never disagree until the next session.
   */
  aliases?: Record<string, string>;
  onAliasesSet?: (next: Record<string, string>) => void;
  /**
   * The session, for the rows that talk REST on their own: the ignore list is
   * per network and read when its page opens, so it needs the address and the
   * bearer rather than a folded state.
   */
  session?: { server: string; token: string };
  /** A network was attached: the app has to re-read `/boot` to see it. */
  onAttached?: () => void;
  /**
   * The last `keep_nick_changed`, straight off the socket: the checkbox follows
   * it so a switch moved on another device does not look untouched here.
   */
  keepNick?: { slug: string; keepNick: boolean };
  /** Bumped by `e2e_request`/`e2e_request_gone`: the consent pane re-reads. */
  consentPing?: number;
  /** A setting another device changed (§4d): the pane draws the value it pushed. */
  settingsPush?: SettingsPush | null;
  /**
   * `presence_error` per network id: the server's own word that its tracking list
   * is full. Keyed by the numeric id the frame carries, because that is what the
   * frame names.
   */
  watchErrors?: Record<string, string>;
  /** The operator's block, as `server_settings_changed` pushed it. */
  serverFacts?: ServerFacts | null;
  /** `bundle_hash`: the front-end bundle the server serves. */
  bundle?: Bundle | null;
  /**
   * The local half of `strip_formatting`: the server's key seeds
   * `display.format` at boot, and a write moves both.
   */
  onStrip?: (strip: boolean) => void;
  /** `recover` (#581) for one network: the socket carries it, so the app sends it. */
  onRecover?: (slug: string) => void;
  /** `oper`: the ircd's own OPER, sent once and never stored. */
  onOper?: (slug: string, name: string, password: string) => void;
}

/**
 * The settings screen.
 *
 * A shell, not a list of hand-written blocks: the rows come from
 * `preferences.ts`, so a new setting is one entry there and nothing here. The
 * left rail is the groups, the right pane is the rows of the chosen group, and
 * the search cuts across both — with five rows it is a convenience, with fifty
 * it is the only way in.
 *
 * Every choice is applied the moment it is picked: a settings screen with a
 * "save" button asks a question the switch has already answered.
 */
export function SettingsDialog({
  values,
  onChange,
  onClose,
  watch,
  watchNetworks,
  onWatchSet,
  highlights,
  highlightsError,
  onHighlightSet,
  aliases,
  onAliasesSet,
  session,
  onAttached,
  keepNick,
  consentPing,
  settingsPush,
  watchErrors = {},
  serverFacts = null,
  bundle = null,
  onStrip,
  onRecover,
  onOper,
}: Props) {
  const tr = useT();
  const panel = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<PreferenceGroupId>('look');
  const sections = useMemo(() => filterPreferences(query, tr), [query, tr]);
  const visible = sections.find((section) => section.group.id === group) ?? sections[0];
  const total = sections.reduce((count, section) => count + section.preferences.length, 0);

  /**
   * The same sentence, once per screen.
   *
   * The door opens this dialog with no session, so every REST-backed block falls
   * back to «si popola quando sei dentro un server». Said under each of seven
   * headings it read as seven features that were broken; said once, at the top of
   * the pane, it reads as the state of the screen. When only some blocks are
   * waiting (a switch that works, a roster that does not) the line stays under the
   * block it belongs to, and the first of a repeated sentence keeps it.
   */

  // `onClose` arrives as a fresh arrow on every parent render (a row landing is enough),
  // and an effect that depended on it re-ran the whole capture: the old opener got the
  // focus back and the panel took it again, so the field the reader was typing in lost the
  // keyboard mid-sentence. The handler is read through a ref and the trap is installed
  // once per open.
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => {
    // The panel takes the focus, not the first switch: a focus ring painted on
    // load reads as "this one is chosen", and the chosen one is already marked.
    const opener = document.activeElement as HTMLElement | null;
    panel.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        close.current();
        return;
      }
      if (event.key !== 'Tab') return;
      // A dialog that says aria-modal has to keep the keyboard inside: Tab and
      // Shift+Tab wrap on the panel's own controls instead of walking into the
      // dimmed screen behind it.
      const reachable = panel.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), select, textarea, [href], [tabindex]:not([tabindex="-1"])',
      );
      if (!reachable || reachable.length === 0) return;
      const first = reachable[0];
      const last = reachable[reachable.length - 1];
      if (!panel.current?.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
        return;
      }
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!panel.current?.contains(event.target as Node)) close.current();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown);
      // Closing returns the reader where they were: Esc that drops focus on
      // <body> loses the place for anybody on a keyboard.
      opener?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // A search that hides the group you were looking at lands on the first group
  // that still has a match, so typing never leaves an empty pane.
  const shown = visible ?? { group: { id: group, label: 'shell.group.look' as const }, preferences: [] };

  const caps = {
    session: session !== undefined,
    networks: (watchNetworks?.length ?? 0) > 0,
    aliases: aliases !== undefined && onAliasesSet !== undefined,
    highlights: highlights !== undefined && highlights !== null && onHighlightSet !== undefined,
    watch: watch !== undefined && onWatchSet !== undefined,
  };
  const awayKeys = shown.preferences.map((preference) => awayKey(preference, caps));
  // Every block of this pane is waiting on the same login, so the sentence is the
  // pane's and not the block's. The keys differ (a roster is plural, a watch list
  // is not) but they are one fact about the screen, and the first says it.
  const paneAway = awayKeys.length > 0 && awayKeys.every((key) => key !== null);

  const awaySeen = new Set<string>();
  const awayNote = (key: Key) => {
    const text = tr(key);
    // The pane has already said it, in one line, above every block.
    if (paneAway || awaySeen.has(text)) return null;
    awaySeen.add(text);
    return <p className="settings-note">{text}</p>;
  };

  return (
    <div className="settings-backdrop">
      <div
        className="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={panel}
      >
        <header className="settings-head">
          <h2 id="settings-title">{tr('shell.settings.title')}</h2>
          <label className="settings-search">
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={tr('shell.settings.search')}
              aria-label={tr('shell.settings.search')}
              spellCheck={false}
            />
          </label>
          <button
            type="button"
            className="settings-close"
            onClick={onClose}
            aria-label={tr('common.close')}
          >
            Esc
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-rail" aria-label={tr('shell.settings.title')}>
            {sections.map((section) => (
              <button
                key={section.group.id}
                type="button"
                className={section.group.id === shown.group.id ? 'is-on' : ''}
                aria-current={section.group.id === shown.group.id}
                onClick={() => setGroup(section.group.id)}
              >
                {(() => {
                  const Glyph = SETTING_ICONS[section.group.icon];
                  return <Glyph size={17} className="setting-icon" />;
                })()}
                {tr(section.group.label)}
              </button>
            ))}
            {sections.length === 0 && (
              <p className="settings-empty">{tr('shell.settings.empty', { query })}</p>
            )}
          </nav>

          <div className="settings-pane">
            {paneAway && (
              <p className="settings-away">{tr(awayKeys[0] as Key)}</p>
            )}
            {shown.preferences.map((preference) => (
              <section key={preference.id} className="settings-block">
                <h3>
                  {(() => {
                    const Glyph = SETTING_ICONS[preference.icon];
                    return <Glyph size={16} className="setting-icon" />;
                  })()}
                  {tr(preference.label)}
                </h3>
                {preference.note && <p className="settings-note">{tr(preference.note)}</p>}
                {preference.kind === 'network' ? (
                  // REST, per network, read when the page opens: the form opens
                  // on stored values, because every write here is
                  // omit-versus-blank.
                  session && watchNetworks && watchNetworks.length > 0 ? (
                    <NetworkPane
                      server={session.server}
                      token={session.token}
                      networks={watchNetworks}
                      onAttached={onAttached}
                      keepNick={keepNick}
                      onRecover={onRecover}
                      onOper={onOper}
                    />
                  ) : awayNote('shell.pref.network.away')
                ) : preference.kind === 'credentials' ? (
                  // The account's own credentials: a session bearer reads and
                  // writes them, a per-client token is refused (`403
                  // client_token_scope`) and the pane says so once.
                  session ? (
                    <CredentialsPane server={session.server} token={session.token} />
                  ) : awayNote('shell.pref.ignores.away')
                ) : preference.kind === 'ignores' ? (
                  // REST, per network, read when the page opens: nothing
                  // broadcasts a change, so this page fetches its own answer.
                  session && watchNetworks && watchNetworks.length > 0 ? (
                    <IgnoreList
                      server={session.server}
                      token={session.token}
                      networks={watchNetworks}
                    />
                  ) : awayNote('shell.pref.ignores.away')
                ) : preference.kind === 'e2eDevices' ? (
                  // REST, per network: the identity is the account's on that network,
                  // and this page only reads it.
                  session && watchNetworks && watchNetworks.length > 0 ? (
                    <E2eDevicesPane
                      server={session.server}
                      token={session.token}
                      networks={watchNetworks}
                      consentPing={consentPing}
                    />
                  ) : awayNote('shell.pref.ignores.away')
                ) : preference.kind === 'pushDevices' ? (
                  // REST, per account: the roster is what other devices
                  // registered, and this page manages it rather than creating it.
                  session ? (
                    <PushDevicesPane server={session.server} token={session.token} />
                  ) : awayNote('shell.push.away')
                ) : preference.kind === 'dccAutoAccept' ? (
                  // REST, per network, read when the page opens: the switch is
                  // the server's stored flag, so this page asks rather than
                  // guessing from what the session is doing.
                  session && watchNetworks && watchNetworks.length > 0 ? (
                    <DccAutoAcceptPane
                      server={session.server}
                      token={session.token}
                      networks={watchNetworks}
                    />
                  ) : awayNote('shell.pref.ignores.away')
                ) : preference.kind === 'perform' ? (
                  // REST, per network, and read at 001: this page edits what the
                  // next reconnect will run, not the session that is up now.
                  session && watchNetworks && watchNetworks.length > 0 ? (
                    <PerformList
                      server={session.server}
                      token={session.token}
                      networks={watchNetworks}
                    />
                  ) : awayNote('shell.pref.perform.away')
                ) : preference.kind === 'prefs' ? (
                  // The account's settings on the server: read when the page
                  // opens, written one at a time, and each answer is the stored
                  // value. Two of the three only take effect later, and the pane
                  // says so rather than pretending the switch is instant.
                  session ? (
                    <PrefsPane
                      settingsPush={settingsPush}
                      serverFacts={serverFacts}
                      bundle={bundle}
                      server={session.server}
                      token={session.token}
                      // `strip_formatting` has a local twin: the pane writes
                      // both, so the thread follows the switch before the server
                      // answers anything.
                      networks={watchNetworks}
                      onStripLocal={onStrip}
                    />
                  ) : awayNote('shell.pref.prefs.away')
                ) : preference.kind === 'aliases' ? (
                  // REST, and the whole identity's map: the expansion itself is
                  // the composer's job (`alias.ts`), this screen only edits data.
                  session && aliases && onAliasesSet ? (
                    <AliasList
                      server={session.server}
                      token={session.token}
                      aliases={aliases}
                      onSaved={onAliasesSet}
                    />
                  ) : awayNote('shell.pref.aliases.away')
                ) : preference.kind === 'vhost' ? (
                  // One view for the whole account: a vhost belongs to the
                  // identity, not to a network.
                  session ? (
                    <VhostList server={session.server} token={session.token} />
                  ) : awayNote('shell.pref.vhost.away')
                ) : preference.kind === 'highlight' ? (
                  // Server state, like the watch list below it: the answer to a
                  // push, so it needs a session and a socket that can carry one.
                  highlights && onHighlightSet ? (
                    <HighlightList
                      patterns={highlights}
                      error={highlightsError ?? null}
                      onSet={onHighlightSet}
                    />
                  ) : awayNote('shell.pref.highlight.away')
                ) : preference.kind === 'watch' ? (
                  // The watch list holds no stored value: it edits what the
                  // server remembers about nicks, so it needs a live session
                  // and is the one row that can be absent.
                  watch && onWatchSet ? (
                    <Watchlist
                      watch={watch}
                      networks={watchNetworks ?? []}
                      onSet={onWatchSet}
                      errors={watchErrors}
                    />
                  ) : awayNote('shell.pref.watchlist.away')
                ) : preference.kind === 'servers' ? (
                  // The one row whose value is not a word: it edits the address
                  // book the door reads, through the same store.
                  <ServerBook />
                ) : preference.kind === 'switch' ? (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={values[preference.id] === true}
                    className={`settings-switch ${values[preference.id] === true ? 'is-on' : ''}`}
                    onClick={() => onChange(preference.id, values[preference.id] !== true)}
                  >
                    <span className="settings-switch-track" aria-hidden="true">
                      <span className="settings-switch-knob" />
                    </span>
                    <span>{values[preference.id] === true ? tr('common.on') : tr('common.off')}</span>
                  </button>
                ) : preference.id === 'theme' ? (
                  // The same swatches the door's menu draws: one choice, one
                  // control, whichever screen asks for it. The server's gallery
                  // sits under them: the palettes are this shell's, the gallery
                  // is the account's.
                  <>
                  <div className="settings-themes" role="group" aria-label={tr(preference.label)}>
                    {(preference.choices ?? []).map((choice: PreferenceChoice) => (
                      <button
                        key={choice.value}
                        type="button"
                        className={`settings-theme ${
                          values[preference.id] === choice.value ? 'is-on' : ''
                        }`}
                        aria-pressed={values[preference.id] === choice.value}
                        onClick={() => onChange(preference.id, choice.value)}
                      >
                        <ThemeSwatch theme={choice.value as Theme} />
                        <span>{tr(choice.label)}</span>
                      </button>
                    ))}
                  </div>
                  {session !== undefined && (
                    <ThemeGallery
                      server={session.server}
                      token={session.token}
                      scheme={themeMeta(values.theme as Theme).scheme}
                    />
                  )}
                  </>
                ) : usesMenu(preference) ? (
                  // More than three values: one line that opens, instead of a
                  // row that wraps into a paragraph.
                  <span className="settings-select">
                    <select
                      aria-label={tr(preference.label)}
                      value={String(values[preference.id] ?? '')}
                      onChange={(event) => onChange(preference.id, event.target.value)}
                    >
                      {(preference.choices ?? []).map((choice: PreferenceChoice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.selfNamed
                            ? LANGUAGE_LABELS[choice.value as 'it' | 'en']
                            : tr(choice.label)}
                        </option>
                      ))}
                    </select>
                    <ChevronDownIcon size={16} className="setting-icon" />
                  </span>
                ) : (
                  <div className="settings-choices" role="group" aria-label={tr(preference.label)}>
                    {(preference.choices ?? []).map((choice: PreferenceChoice) => (
                      <button
                        key={choice.value}
                        type="button"
                        className={values[preference.id] === choice.value ? 'is-on' : ''}
                        aria-pressed={values[preference.id] === choice.value}
                        title={choice.hint ? tr(choice.hint) : undefined}
                        onClick={() => onChange(preference.id, choice.value)}
                      >
                        {choice.selfNamed ? LANGUAGE_LABELS[choice.value as 'it' | 'en'] : tr(choice.label)}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            ))}
          </div>
        </div>

        <footer className="settings-foot">
          {/* The promise is the sentence; the count is a fact about the pane, and
              it used to open the line like a build stamp. */}
          <span className="settings-foot-note">{tr('shell.footer')}</span>
          <span className="settings-foot-count">{tr('shell.settings.count', { n: total })}</span>
          <button type="button" className="btn-primary" onClick={onClose}>
            {tr('common.done')}
          </button>
        </footer>
      </div>
    </div>
  );
}
