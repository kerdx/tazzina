# tazzina

Il client desktop di [grappa](https://grappa.chat), in stile chat moderna: bolle, conversazioni,
media — lo stesso bouncer che hai già.

Nome e posizione nella famiglia: `grappa` è il distillato (il bouncer), `cicchetto` il bicchiere
al banco (web/PWA), `shottino` il colpo al terminale, `bicchierino` la facciata IRC, `Resentin`
l'Android, `Cordiale` il desktop nativo in Slint. **`tazzina` è la tazza che tieni davanti al
tavolo**: il client desktop a conversazioni.

![la porta](docs/screenshots/door.png)

![la chat](docs/screenshots/chat.png)

## Cosa c'è

| pezzo | stato |
|---|---|
| `crates/tazzina-core` | codec Phoenix v2, eventi permissivi, REST, handshake WS — **26 test, verificato contro il live** |
| `crates/tazzina` | binario di ispezione: `config`, `login`, `me`, `boot`, `tail` |
| `crates/tazzina-serve` | shell di sviluppo: serve la UI e fa da stack di rete al browser (grappa non manda CORS) |
| `ui/` | React 19 + Vite, senza framework CSS: onboarding con scelta del server, sidebar conversazioni, thread a bolle, rail membri |
| `src-tauri/` | shell Tauri 2 con i tre comandi (`probe`, `login`, `boot`) — **da compilare**, vedi prerequisiti |

## Come vederla adesso, senza WebKit

```sh
npm --prefix ui install
npm --prefix ui run build
cargo run -p tazzina-serve          # http://127.0.0.1:4173
```

Poi, nel browser:

- `http://127.0.0.1:4173/` — la porta: metti **l'indirizzo del tuo server** (anche `http://IP:PORTA`
  in LAN), verifica, e connettiti con un per-client token o nick e password;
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
- upgrade con bearer finto → **500**, dove il contratto dice 403: il client lo riporta come tale
  invece di fingersi un errore di rete. Da segnalare a monte.

## Quello che manca, dichiarato

- **Lo scrollback live non è mappato**: la forma delle righe di `message` è del server e non la
  invento. Finché non c'è un campione reale, una connessione vera mostra le conversazioni da
  `/boot` e un thread vuoto con la spiegazione; la demo è vestita.
- Il socket non è ancora nella UI (il core lo sa fare: `tazzina tail`).
- Nessuna persistenza del token oltre `localStorage`, nessun keyring.
- I video non ci sono ancora (pipeline `image`/`infer` + player di sistema), e niente E2E.
