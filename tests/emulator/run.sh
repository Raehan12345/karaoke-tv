# runs inside the emulator job: install the published app, open it, drive the page over the WebView devtools socket
set -x
OUT=out/$LABEL; mkdir -p $OUT
curl -fsSL -o app.apk https://github.com/Raehan12345/karaoke-tv/releases/download/apk/karaoke-tv.apk
adb install -r app.apk
adb shell dumpsys webviewupdate > $OUT/webview.txt
adb logcat -c
adb shell am start -n com.karaoke.tv/.MainActivity
sleep 30
adb exec-out screencap -p > $OUT/0-launch.png
SOCK=$(adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -1)
echo "socket: $SOCK"
adb forward tcp:9222 localabstract:$SOCK
curl -s localhost:9222/json/version
SHOT="adb exec-out screencap -p" timeout 900 node tests/emulator/cdp.js 9222 $OUT
adb logcat -d > $OUT/logcat.txt
grep -iE "chromium|youtube|console|media" $OUT/logcat.txt | tail -400 > $OUT/logcat-filtered.txt
exit 0
