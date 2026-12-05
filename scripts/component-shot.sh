#!/bin/sh
# Look at a snippet of markup in the engine the app ships, with the real tokens.
#
#     printf '<div class="day-separator">Oggi</div>' \
#       | scripts/component-shot.sh /tmp/day.png dark bubbles
#
# `tazzina-serve` is not needed and no account is: the fixture loads the **built**
# `ui/dist` CSS, so it is the same stylesheet the window gets, and `door-shot.py`
# renders it in WebKitGTK at the scale you ask for. Use it to decide whether a
# component reads — the day seam, a chip, a row — without a logged-in session and
# without opening the app.
#
# arguments: <out.png> [theme=dark] [skin=bubbles] [width=760] [scale=2]
set -e

out=${1:-/tmp/component.png}
theme=${2:-dark}
skin=${3:-bubbles}
width=${4:-760}
scale=${5:-2}

cd "$(dirname "$0")/.."
# The newest build: `npm --prefix ui run build` first, or this shoots last week's rules.
css=$(ls -t ui/dist/assets/index-*.css 2>/dev/null | head -1)
if [ -z "$css" ]; then
  echo "no built stylesheet: run npm --prefix ui run build" >&2
  exit 1
fi

body=$(cat)
case "$theme" in
  *light*) scheme=light ;;
  *) scheme=dark ;;
esac

fixture=$(mktemp /tmp/component-shot-XXXXXX.html)
{
  echo "<!doctype html>"
  echo "<html data-theme=\"$theme\" data-scheme=\"$scheme\" data-skin=\"$skin\">"
  echo "<head><meta charset=\"utf-8\">"
  echo "<link rel=\"stylesheet\" href=\"file://$PWD/$css\">"
  echo "<style>body{margin:0;padding:16px 24px;background:var(--canvas);color:var(--text-primary);font-family:var(--font-ui)}</style>"
  echo "</head><body>"
  echo "$body"
  echo "</body></html>"
} > "$fixture"

WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 \
  python3 scripts/door-shot.py shot "file://$fixture" "$width" 320 "$out" --scale "$scale" >/dev/null
rm -f "$fixture"
echo "$out"
