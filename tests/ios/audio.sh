#!/bin/bash
# Virtual mic for the simulator: BlackHole as the Mac's default input + output, so a tone played with afplay
# is what the simulated iPhone's mic hears. Prints what it found; never fails the job (silence still tests the pipeline).
set -x
brew install --cask blackhole-2ch >&2 || true
brew install switchaudio-osx sox >&2 || true
sudo killall coreaudiod || true; sleep 5
SwitchAudioSource -a -t input; SwitchAudioSource -a -t output
SwitchAudioSource -t input -s "BlackHole 2ch" && SwitchAudioSource -t output -s "BlackHole 2ch"
SwitchAudioSource -c -t input; SwitchAudioSource -c -t output
sox -n -r 48000 -c 2 -b 16 /tmp/tone440.wav synth 900 sine 440 vol 0.5 || true
# who may use the Mac's mic (the simulator's audio comes through the host)
sqlite3 "$HOME/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,auth_value from access where service like '%Microphone%'" || true
sudo sqlite3 "/Library/Application Support/com.apple.TCC/TCC.db" "select service,client,auth_value from access where service like '%Microphone%'" || true
exit 0
