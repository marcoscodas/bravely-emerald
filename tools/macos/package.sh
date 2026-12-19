#!/bin/bash
# Packs build-mac/out/dist into "build-mac/Bravely Emerald.app". Never copies saves: the app keeps
# them in ~/Library/Application Support/Bravely Emerald/userdata, outside the bundle, so a rebuild
# or a new copy of the app leaves them alone. Run after tools/macos/build.sh (which calls this).
set -eEo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
. "$ROOT/tools/windows/lib_cache.sh"
bravely_trap tools/macos/package.sh
SRC="build-mac/out/dist"
APP="build-mac/Bravely Emerald.app"
STRIP="build-mac/toolchain/bin/i686-w64-mingw32-strip"
[ -f "$SRC/pokeemerald.exe" ] || die "build first (tools/macos/build.sh)"
VERSION="$(head -n 1 VERSION | tr -d '[:space:]')"

rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/game"
cp "$SRC/pokeemerald.exe" "$APP/Contents/Resources/game/"
[ -x "$STRIP" ] && "$STRIP" "$APP/Contents/Resources/game/pokeemerald.exe"   # 32 MB with symbols, about a third without
cp -R "$SRC/app0" "$APP/Contents/Resources/game/app0"
cp "$SRC/userdata/settings.txt" "$APP/Contents/Resources/settings.txt"
cp tools/macos/launcher.sh "$APP/Contents/MacOS/BravelyEmerald"
chmod +x "$APP/Contents/MacOS/BravelyEmerald"
cat > "$APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleName</key><string>Bravely Emerald</string>
    <key>CFBundleDisplayName</key><string>Bravely Emerald</string>
    <key>CFBundleIdentifier</key><string>local.bravely-emerald</string>
    <key>CFBundleExecutable</key><string>BravelyEmerald</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>$VERSION</string>
    <key>CFBundleVersion</key><string>$VERSION</string>
    <key>LSApplicationCategoryType</key><string>public.app-category.role-playing-games</string>
    <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
EOF
echo "=== Packed: $ROOT/$APP ==="
echo "It is for your own use: the app holds the game's data, so please do not share it."
