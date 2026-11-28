# tazzina

Il client desktop di [grappa](https://grappa.chat), in stile chat moderna: conversazioni, bolle,
media — sullo stesso bouncer che hai già.

`grappa` è il distillato (il bouncer), `cicchetto` il bicchiere al banco (web/PWA), `shottino` il
colpo al terminale, `bicchierino` la facciata IRC, `Resentin` l'Android, `Cordiale` il desktop
nativo in Slint. **`tazzina` è la tazza che tieni davanti al tavolo**: il client desktop a
conversazioni.

![la porta](docs/screenshots/door.png)

![la chat, tema scuro](docs/screenshots/chat-dark.png)

![la chat, tema chiaro](docs/screenshots/chat-light.png)

## Cosa c'è

| pezzo | stato |
|---|---|
| `crates/tazzina-core` | codec Phoenix v2, eventi permissivi, REST, handshake WS, **modelli del wire tipizzati** — **33 test, verificato end-to-end contro un grappa locale** |
| `crates/tazzina` | binario di ispezione: `config`, `login`, `me`, `boot`, `tail` |
| `crates/tazzina-serve` | shell di sviluppo: serve la UI e fa da stack di rete al browser (grappa non manda CORS) |
| `ui/` | React 19 + Vite, design system proprio, due temi, nessun framework CSS |
| `src-tauri/` | shell Tauri 2 con i tre comandi (`probe`, `login`, `boot`) — **da compilare**, vedi prerequisiti |

## Design

Non è "scuro con gli angoli tondi": la grammatica è quella di Telegram Desktop, dichiarata in
token e non improvvisata caso per caso.

- **Palette** — le superfici del tema *Night* (`#17212b` sidebar, `#0e1621` canvas, `#182533`
  bolle in arrivo, `#2b5278` in uscita, accento `#5288c1`) e quelle del tema *Classic* chiaro
  (sidebar bianca, bolla in uscita `#eeffde`, accento `#3390ec`). Cambiano solo i token: un
  attributo su `<html>` e i componenti non sanno nemmeno che tema stanno vestendo.
- **Tipografia** — Inter Variable, self-hosted nel bundle (nessuna richiesta di rete a runtime),
  scala 11/12/13/14/15/20/28, `line-height` 1.45 sul testo dei messaggi.
- **Spazio** — griglia da 4px (`--space-1…8`), riga conversazione 72px, avatar 54px, sidebar
  400px, rail 340px: proporzioni di Telegram, non numeri scelti a occhio.
- **Icone** — un set SVG disegnato su griglia 24px con stroke 1.6, `currentColor`. Zero emoji
  usate come icone.
- **Avatar** — otto coppie di gradienti curate (non un hash su 360° di tinta, che produce olive
  e neon), squadrata per le finestre, tonda per le persone, con pallino di presenza.
- **Stati, non decorazioni** — hover, `is-active`, `is-on`, `:focus-visible` con anello
  sull'accento, `aria-selected`/`aria-pressed`, ruoli `listbox`/`log`/`tab`, rispetto di
  `prefers-reduced-motion`.
- **Dettagli che contano** — raggruppamento dei messaggi consecutivi dello stesso autore (avatar
  solo sul primo), nomi colorati come il proprio avatar, separatore «N messaggi non letti»,
  quote, allegati edge-to-edge con orario sopra l'immagine, azioni a comparsa su hover,
  scorciatoia `⌘K`, pulsante "vai ai più recenti" quando si è scrollati su.
- **Membri in ordine di grado** — `~ & @ % +` e poi gli altri, dentro tre intestazioni
  (Operatori / Voice / Membri) con conteggio; un prefisso sconosciuto non viene nascosto né
  promosso, e la riga di chi sei tu porta il chip `TU`. La regola vive in `ui/src/members.ts` con
  sette test (`npm --prefix ui test`), non in un `sort` sparso nel JSX.
- **Lista densa** — riga conversazione 60px con avatar 42px: la densità di una lista che si legge,
  non di una vetrina.
- **Colonne ridimensionabili** — le maniglie stanno sulle cuciture: trascini, doppio click torna al
  default, da tastiera le frecce (Shift per passi larghi) e `Home`. `role="separator"` con
  `aria-valuenow`, larghezze persistite, e un limite che non lascia mai la conversazione sotto i
  420px — anche quando la finestra si stringe (`ui/src/layout.ts`, sette test).

Tema chiaro: `http://127.0.0.1:4173/?theme=light#demo`. Il tema scelto resta in `localStorage`.

## Come vederla adesso, senza WebKit

```sh
npm --prefix ui install
npm --prefix ui test            # la regola d'ordinamento dei membri
npm --prefix ui run build
cargo run -p tazzina-serve          # http://127.0.0.1:4173
```

- `http://127.0.0.1:4173/` — la porta: metti **l'indirizzo del tuo server** (anche
  `http://IP:PORTA` in LAN), verifica, e connettiti con un per-client token o nick e password;
- `http://127.0.0.1:4173/#demo` — la demo, senza credenziali.

La porta è loopback e senza autenticazione propria: serve a guardare, non a esporre.

## La shell Tauri

`src-tauri` è escluso dal workspace principale di proposito: `tauri-build` vuole il webview di
sistema a build time, e i crate del wire devono compilare senza. Su Debian/Ubuntu:

```sh
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
                 build-essential curl wget file libssl-dev
cargo install tauri-cli --version '^2'
cd src-tauri && cargo tauri dev
```

Nel pacchetto i tre comandi sono `#[tauri::command]` in-process: la UI non fa rete, il token non
passa dal webview. In sviluppo li serve `tazzina-serve` con gli stessi nomi e la stessa forma JSON,
quindi `ui/src/api.ts` non cambia una riga fra i due trasporti.

## Le forme del wire non sono indovinate

`crates/tazzina-core/src/wire.rs` implementa `Boot`, `Channel`, `Network`, `Row`,
`MessageKind`, `MessageEvent`, `ReadCursorSet` e `Subject` leggendo i nomi dei campi da
`cicchetto/src/lib/wireTypes.ts` del bouncer — un file **generato dal server** dai suoi moduli wire
(`scripts/mix.sh grappa.gen_wire_types`), non documentazione scritta a mano. Da lì:

- `networks` è dichiarato `Network | VisitorNetwork[]`, quindi il decoder accetta **sia l'oggetto
  sia l'array** (c'è un test per entrambi);
- un `kind` che questa build non conosce diventa `MessageKind::Other` invece di far fallire la
  riga;
- `meta` passa intatto, `body`/`dm_with` sono opzionali.

Lato UI, `ui/src/boot.ts` mappa `/boot` nella lista conversazioni e nei thread: un canale
dichiarato senza storia diventa una finestra con thread vuoto, una DM esiste perché ha storia, e
le righe di membership diventano righe di sistema leggibili («Lucy è entrato»). Non inventa
contatori: i non letti sono di `/me`, e finché `/me` non c'è il badge resta a zero.

## Contratto

Il contratto è `docs/CLIENT_PROTOCOL.md` del bouncer. Le due regole che modellano il codice:

1. **il wire è additive-only** — un `kind` sconosciuto o un campo nuovo sono dati, mai errori;
2. **REST per le risorse, Channels per gli eventi**, e il cold boot sono **due** richieste
   (`GET /boot` + `GET /me`), piatte sulla dimensione dell'account.

Dettagli pinnati dai test: frame v2 come array `[join_ref, ref, topic, event, payload]` (con
decoder che accetta anche gli oggetti v1), bearer nel `Sec-WebSocket-Protocol`, `client_proto`
sulla query string, `X-Grappa-Client-Id` (UUID v4) su ogni richiesta REST, topic user-rooted con
fold **solo ASCII**, stato delle finestre sul **topic utente**.

## Verificato contro l'istanza live

- `GET /api/config` → `1.7.0`, `protocol_version 68`, `min_protocol_version 1`, tutto ok;
- upgrade senza bearer → **403** (da contratto);
- upgrade con bearer finto → **403** (da contratto), una volta corretto il client.

**Correzione a una nota precedente.** Avevo scritto che un bearer invalido produceva un `500` e che
fosse un difetto del server. Era **il mio**: il token va mandato al trasporto Phoenix
**codificato in base64** (`Base.decode64!(token, padding: false)` nel trasporto), e mandando l'UUID
grezzo i suoi `-` facevano esplodere il decode. Il difetto è mio, la correzione è in
`ws::bearer_subprotocol/1` con due test, e sul server vero ora si vede il 403 che il contratto
promette.

## End-to-end, in locale

`scripts/local-grappa.sh up` alza un grappa **tuo** su `http://localhost:4000` con un ircd (Ergo)
sull'altra estremità di una rete docker privata, crea l'account `tazzina` e la rete `azzurra` con
`#tazzina` in autojoin. Nessun server di terzi, nessuna credenziale condivisa.

Contro quello, il giro è chiuso e verificato:

| passo | esito |
|---|---|
| `POST /auth/login` | token, `subject` tipizzato (`Subject::User { name: "tazzina" }`) |
| `GET /boot` | parsato dai modelli di `wire.rs`: 1 network, `#tazzina` autojoin, riga `join` reale |
| `GET /me` | `home_data`, `badge_count`, `unread_counts`, `read_cursors` |
| `POST /networks/azzurra/channels/#tazzina/messages` | **201** con la riga `privmsg` di ritorno |
| socket | join del topic utente (`{"protocol_version":68}`) **e** del topic del canale, che risponde `{"read_cursor":45,"window_counts":{…}}` |
| eventi | `joined`, `channel_modes_changed`, `message`, `read_cursor_set`, `window_counts`, più il resto inoltrato come «nuovo» |

Due cose misurate sul campo, non dedotte: **`server_time` è in millisecondi** (1795864159495), e i
messaggi arrivano **solo** sul topic del canale — un client che joinsse solo il topic utente non
vedrebbe una riga di traffico.

## Quello che manca, dichiarato

- **Il socket non è ancora nella UI**: il core lo sa fare e lo fa (`tazzina tail`, verificato
  contro il grappa locale), ma la UI riceve solo `/boot`. Manca il relay verso il webview e il
  composer collegato; è il prossimo pezzo, insieme a `/me` per i numerini.
- **`/me` non è collegato**: cursori di lettura, `unread_counts` e badge restano a zero finché non
  lo è. È il prossimo pezzo, ed è anche quello che accende i numerini.
- Nessuna persistenza del token oltre `localStorage`, nessun keyring.
- Niente video né E2E: arrivano dopo, con la pipeline `image`/`infer` e vodozemac.
