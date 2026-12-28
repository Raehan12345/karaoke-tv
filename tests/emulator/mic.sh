# runs inside the emulator (mic job): this checkout on :8080 (the app opens http://localhost:8080/ via adb reverse),
# install the app built from this commit, open it, then tests/emulator/mic.js drives TV + phone
set -x
OUT=out/mic; mkdir -p $OUT
python3 -m http.server 8080 > $OUT/http.log 2>&1 &
adb install -r app.apk
adb reverse tcp:8080 tcp:8080
adb logcat -c
adb shell am start -n com.karaoke.tv/.MainActivity
for i in $(seq 60); do SOCK=$(adb shell cat /proc/net/unix | grep -o 'webview_devtools_remote_[0-9]*' | head -1); [ -n "$SOCK" ] && break; sleep 2; done
echo "socket: $SOCK"
adb forward tcp:9222 localabstract:$SOCK
sleep 10
timeout 1500 node tests/emulator/mic.js 9222 $OUT; RC=$?
adb logcat -d > $OUT/logcat.txt
grep -E "AndroidRuntime|FATAL|Exception|karaoke|AudioTrack|AudioFlinger" $OUT/logcat.txt | grep -v "^$" | tail -150
exit $RC
