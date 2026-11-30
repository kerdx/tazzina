#!/usr/bin/env bash
# A grappa you own, with an IRC server beside it, for testing tazzina end-to-end.
#
#   scripts/local-grappa.sh up      # grappa on http://localhost:4000 + Ergo on 6667
#   scripts/local-grappa.sh down    # stop and remove both (the volume survives)
#   scripts/local-grappa.sh purge   # ...and delete the database too
#
# Nothing leaves the machine: Ergo is the upstream, grappa is the bouncer, and
# the only network they touch is a private docker bridge. Credentials are the
# throwaway ones below — this is a test harness, not a deployment.
set -euo pipefail

NAME=tazzina-grappa
IRCD=tazzina-ircd
NET=tazzina-net
VOL=tazzina-grappa
USER=tazzina
PASSWORD=una-password-di-prova
NETWORK=azzurra
CHANNEL='#tazzina'

prog="${0##*/}"

up() {
  docker network inspect "$NET" >/dev/null 2>&1 || docker network create "$NET" >/dev/null

  if ! docker inspect "$IRCD" >/dev/null 2>&1; then
    echo "starting $IRCD (ergo) on $NET"
    docker run -d --name "$IRCD" --network "$NET" ghcr.io/ergochat/ergo:stable >/dev/null
  else
    # A container that exists but is stopped is the common case after a reboot:
    # without this the script skipped `docker run`, never waited, and died on the
    # first `curl` with the exit status curl uses for "cannot connect".
    docker start "$IRCD" >/dev/null
  fi

  if ! docker inspect "$NAME" >/dev/null 2>&1; then
    docker volume inspect "$VOL" >/dev/null 2>&1 || docker volume create "$VOL" >/dev/null
    echo "starting $NAME on http://localhost:4000"
    # PHX_HOST is the host clients reach: a port here makes the endpoint url
    # invalid, and every websocket upgrade then fails.
    docker run -d --name "$NAME" --network "$NET" \
      -e PHX_HOST=localhost \
      -p 127.0.0.1:4000:4000 \
      -v "$VOL":/data \
      ghcr.io/vjt/grappa:latest >/dev/null
  else
    docker start "$NAME" >/dev/null
  fi

  # Waited for either way: a container that just started needs the boot, and a
  # stopped one that was restarted needs it too.
  printf 'waiting for grappa'
  for _ in $(seq 1 60); do
    if curl -fsS --max-time 2 http://localhost:4000/api/config >/dev/null 2>&1; then
      echo " — up"
      break
    fi
    printf '.'
    sleep 2
  done

  # Idempotent: create-user fails loudly if it already exists, which is fine.
  docker exec "$NAME" /app/bin/grappa create-user "$USER" --password "$PASSWORD" >/dev/null 2>&1 ||
    true
  docker exec "$NAME" /app/bin/grappa add-network "$USER" "$NETWORK" \
    --server "$IRCD:6667" --nick "$USER" --auth none --no-tls --autojoin "$CHANNEL" >/dev/null 2>&1 ||
    true

  protocol=$(curl -fsS --max-time 3 http://localhost:4000/api/config 2>/dev/null |
    sed -n 's/.*"protocol_version":\([0-9]*\).*/\1/p')
  cat <<TXT

grappa     http://localhost:4000  (protocol ${protocol:-?})
ircd       $IRCD on $NET:6667 (upstream)
account    $USER / $PASSWORD  ·  network $NETWORK  ·  channel $CHANNEL

  tazzina --server http://localhost:4000 login $USER --password '$PASSWORD'
  tazzina --server http://localhost:4000 boot
  tazzina --server http://localhost:4000 tail --user $USER

  # the UI, against this same server:
  cargo run -p tazzina-serve      # http://127.0.0.1:4173
TXT
}

down() {
  docker rm -f "$NAME" "$IRCD" >/dev/null 2>&1 || true
  echo "stopped (volume $VOL kept — 'purge' deletes it)"
}

purge() {
  down
  docker volume rm "$VOL" >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  echo "volume $VOL and network $NET removed"
}

case "${1:-up}" in
  up) up ;;
  down) down ;;
  purge) purge ;;
  *) echo "usage: $prog [up|down|purge]" >&2; exit 2 ;;
esac
