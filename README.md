# tazzina

Il client desktop di [grappa](https://grappa.chat) — chat a bolle, sempre connesso.

Nome e posizione nella famiglia: `grappa` è il distillato (il bouncer), `cicchetto` il
bicchiere al banco (web/PWA), `shottino` il colpo al terminale, `bicchierino` la facciata IRC,
`Resentin` l'Android, `Cordiale` il desktop nativo in Slint. **`tazzina` è la tazza che tieni
davanti al tavolo**: il client desktop con la UI a conversazioni, sullo stesso bouncer.

## Stato: milestone 0 (il filo, prima dei pixel)

Questo repository contiene per ora solo il **core di protocollo**, un crate Rust senza GUI:

| crate | cosa fa |
|---|---|
| `crates/tazzina-core` | codec Phoenix Channels v2, decodifica permissiva degli eventi, client REST, handshake del socket |
| `crates/tazzina` | binario di prova: `config`, `login`, `me`, `boot`, `tail` |

Il core è deliberatamente indipendente dalla GUI: la shell Tauri (milestone 1) lo guidà da
fuori, e gli stessi test girano senza finestre.

## Contratto

Il contratto è `docs/CLIENT_PROTOCOL.md` del bouncer, e le due regole che modellano ogni
tipo qui dentro sono:

1. **il wire è additive-only** — un `kind` sconosciuto o un campo nuovo sono dati, mai errori;
2. **REST per le risorse, Channels per gli eventi** — le letture sono HTTP, il vivo arriva sul
   socket.

Dettagli che il codice rispetta e i test pinnano:

- frame v2 come **array** `[join_ref, ref, topic, event, payload]`, con il decoder che accetta
  anche gli oggetti v1 (un `vsn` sbagliato deve essere diagnosticabile, non muto);
- bearer nel **`Sec-WebSocket-Protocol`** (`base64url.bearer.phx.<token>, phoenix`), mai in URL;
- **`client_proto`** sulla query string; ometterlo significa "trattami come attuale";
- **`X-Grappa-Client-Id`** (UUID v4) su ogni richiesta REST, con l'id di installazione
  persistito: un riavvio non deve sembrare un device nuovo al cap per-client;
- topic **user-rooted** con il segmento del canale ripiegato solo su ASCII (`A-Z`);
- lo stato delle finestre (`joined`, `kicked`, `join_failed`, …) arriva sul **topic utente**,
  non su quello del canale.

## Uso

```sh
cargo test                       # 26 test, nessuna rete

# GET /api/config: identità, floor del protocollo, capability di push
cargo run -q -p tazzina -- config

# un per-client token si crea da una sessione browser (POST /me/client-tokens)
export TAZZINA_TOKEN=…
cargo run -q -p tazzina -- me
cargo run -q -p tazzina -- boot
cargo run -q -p tazzina -- tail --user <nick> --messages-only
```

`--server` (o `TAZZINA_SERVER`) scelgono l'istanza; senza token il binario usa
`$XDG_CONFIG_HOME/tazzina/token`, scritto da `login` con permessi `0600`.

## Verificato contro l'istanza live

- `GET /api/config` → `1.7.0`, `protocol_version 68`, `min_protocol_version 1`, tutti i floor
  richiesti soddisfatti;
- upgrade senza bearer → **403** (come da contratto);
- upgrade con un bearer finto → **500**, dove il contratto dice 403: il client lo riporta come
  tale invece di fingersi un errore di rete. Da segnalare a monte.

## Prossimo passo

Milestone 1: shell Tauri 2 + `ui/` con la lista conversazioni, la lista messaggi virtualizzata
e una bolla con testo misto — il resto del piano (media, notifiche, tray, E2E con vodozemac)
dipende da come regge quella bolla.
