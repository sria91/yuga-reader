#!/bin/sh
# Tauri's runner on macOS (tauri.macos.conf.json). `tauri dev` runs the app as a bare
# binary, so macOS names it after the file, `yuga-app`, in the app menu and the Dock.
# For `run`, this builds as cargo would, then starts the binary from a small
# "Yuga Reader.app" beside it, whose Info.plist gives the app its name.
# Anything else (`build`, for `tauri build`) goes straight to cargo.
set -eu

if [ "${1:-}" != run ]; then
  exec cargo "$@"
fi
shift

# Split the arguments at `--`: cargo's before, the app's after.
cargo_args=""
for arg in "$@"; do
  shift
  [ "$arg" = -- ] && break
  cargo_args="$cargo_args $(printf '%s' "$arg" | sed "s/'/'\\\\''/g; s/^/'/; s/\$/'/")"
done
eval "cargo build $cargo_args"

target_dir=$(cargo metadata --format-version 1 --no-deps |
  sed -n 's/.*"target_directory":"\([^"]*\)".*/\1/p')
name="Yuga Reader"
app="$target_dir/debug/$name.app/Contents"
mkdir -p "$app/MacOS"
ln -f "$target_dir/debug/yuga-app" "$app/MacOS/$name" 2>/dev/null ||
  cp -f "$target_dir/debug/yuga-app" "$app/MacOS/$name"
cat > "$app/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$name</string>
  <key>CFBundleDisplayName</key><string>$name</string>
  <key>CFBundleExecutable</key><string>$name</string>
  <key>CFBundleIdentifier</key><string>dev.yuga.reader.dev</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>NSHighResolutionCapable</key><true/>
</dict>
</plist>
PLIST
exec "$app/MacOS/$name" "$@"
