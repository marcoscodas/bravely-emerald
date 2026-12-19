#!/bin/bash
# Starts the game (a 32-bit Windows program) through Wine. This file is Contents/MacOS/BravelyEmerald
# inside the app. Saves and settings live in ~/Library/Application Support/Bravely Emerald/userdata.
#
# Wine is not part of the app. The first one found is used:
#   $BRAVELY_WINE, Whisky, CrossOver, Wine Stable / Staging / Devel, then wine on PATH.
# It has to run 32-bit programs (Whisky, CrossOver and Wine 9 or newer do).
GAME="$(cd "$(dirname "$0")/../Resources/game" && pwd)"
SEED="$GAME/../settings.txt"
DATA="$HOME/Library/Application Support/Bravely Emerald"
LOG="$DATA/wine.log"

say() { osascript -e "display dialog \"$1\" with title \"Bravely Emerald\" buttons {\"OK\"} default button 1 with icon caution" >/dev/null 2>&1 || echo "$1" >&2; }

WINE=""
for c in "${BRAVELY_WINE:-}" \
         "$HOME/Library/Application Support/com.isaacmarovitz.Whisky/Libraries/Wine/bin/wine64" \
         "/Applications/CrossOver.app/Contents/SharedSupport/CrossOver/bin/wine" \
         "/Applications/Wine Stable.app/Contents/Resources/wine/bin/wine" \
         "/Applications/Wine Staging.app/Contents/Resources/wine/bin/wine" \
         "/Applications/Wine Devel.app/Contents/Resources/wine/bin/wine" \
         "$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" command -v wine 2>/dev/null)" \
         "$(PATH="$PATH:/opt/homebrew/bin:/usr/local/bin" command -v wine64 2>/dev/null)"; do
    if [ -n "$c" ] && [ -x "$c" ]; then WINE="$c"; break; fi
done
if [ -z "$WINE" ]; then
    say "Wine was not found. Install Whisky, CrossOver or Wine (winehq.org), then open Bravely Emerald again."
    exit 1
fi

mkdir -p "$DATA/userdata"
[ -f "$DATA/userdata/settings.txt" ] || cp "$SEED" "$DATA/userdata/settings.txt"
# The game looks for userdata/ next to itself: point that at the folder outside the app.
if [ "$(readlink "$GAME/userdata" 2>/dev/null)" != "$DATA/userdata" ]; then
    rm -rf "$GAME/userdata"
    ln -s "$DATA/userdata" "$GAME/userdata" || { say "Could not link the save folder into the app. Move the app to a folder you can write to."; exit 1; }
fi

export WINEPREFIX="$DATA/prefix"
export WINEDEBUG="${WINEDEBUG:--all}"
export WINEDLLOVERRIDES="${WINEDLLOVERRIDES:-mscoree,mshtml=}"   # no Mono / Gecko install prompts: the game needs neither
cd "$GAME" || exit 1
"$WINE" pokeemerald.exe "$@" > "$LOG" 2>&1
rc=$?
if [ $rc -ne 0 ]; then
    say "The game stopped with an error (code $rc). Details: ~/Library/Application Support/Bravely Emerald/wine.log and userdata/debug.log"
fi
exit $rc
