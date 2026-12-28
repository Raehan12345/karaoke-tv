#!/bin/bash
# Boots an iPhone simulator for tests/ios/run.js and prints UDID=... for $GITHUB_ENV. macOS runner only.
set -x
xcrun simctl list runtimes >&2
UDID=$(xcrun simctl list devices available -j | node -e '
  const d = JSON.parse(require("fs").readFileSync(0)).devices;
  const rt = Object.keys(d).filter((k) => /iOS-\d+/.test(k)).sort((a, b) => parseFloat(b.split("iOS-")[1].replace("-", ".")) - parseFloat(a.split("iOS-")[1].replace("-", ".")));
  for (const k of rt) { const p = d[k].find((x) => /^iPhone \d+$/.test(x.name)) || d[k].find((x) => /^iPhone/.test(x.name)); if (p) { console.error(k, p.name); console.log(p.udid); break; } }')
[ -n "$UDID" ] || { echo "no iPhone simulator" >&2; exit 1; }
xcrun simctl boot "$UDID" >&2
xcrun simctl bootstatus "$UDID" -b >&2
xcrun simctl privacy "$UDID" grant microphone com.apple.mobilesafari >&2 || true
sudo safaridriver --enable >&2 || true
# Safari must be up (first launch is slow) before safaridriver looks for it
for k in WebKitRemoteAutomationEnabled RemoteAutomationEnabled WebKitDeveloperExtras; do xcrun simctl spawn "$UDID" defaults write com.apple.mobilesafari $k -bool YES >&2 || true; done
open -a Simulator --args -CurrentDeviceUDID "$UDID" >&2; xcrun simctl bootstatus booted -b >&2; sleep 15 # safaridriver times out if it has to start Simulator.app itself
xcrun simctl launch "$UDID" com.apple.mobilesafari >&2; sleep 20
xcrun simctl spawn "$UDID" launchctl list 2>/dev/null | grep -iE "webinspector|safari|webkit" >&2
launchctl list | grep -iE "webdriver|webinspector" >&2; ps aux | grep -iE "webinspector|webdriverd" | grep -v grep >&2
echo "UDID=$UDID"
