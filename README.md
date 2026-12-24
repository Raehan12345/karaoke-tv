# Karaoke TV

A free karaoke app for smart TVs, built like a karaoke bar:

- **Thousands of songs.** Every karaoke video from big YouTube karaoke channels (English, Korean, Japanese, Tagalog, Indonesian, Cantonese) goes into a song list. It updates itself every week.
- **Browse** by popular artist, genre or language, or search by song or artist.
- **My favourites.** Each TV remembers what gets sung most.
- **Phone remote.** Guests scan the QR code, type their name, search and queue songs, and pause or skip.
- **Phone as mic.** No mic? Sing into your phone and it plays through the TV.
- **Fair rotation.** A new singer gets in before someone's second song.
- **"Next up" screen** with the singer's name and a countdown before each song.
- **Reactions.** 👏 ❤️ 🔥 🎉 from phones float across the TV.
- **TV remote controls.** Arrows, OK and Back, and it works on old TV browsers too.

Nothing is paid. GitHub hosts and builds it, YouTube plays the videos, PeerJS links the phones, and MusicBrainz supplies genres.

| File | What it is |
|---|---|
| `index.html` | The TV app |
| `remote.html` | The phone remote and phone mic |
| `mic-worklet.js` | Low-latency phone mic audio (phone capture + TV jitter buffer) |
| `games.js` | Party games (Guess the Song, Song Roulette) |
| `t2s.js` | Traditional to Simplified Chinese table for search |
| `build_catalog.py` | Builds `catalog.json`, the song list (run by GitHub, weekly) |
| `.github/workflows/build.yml` | GitHub's to-do list: builds the song list and the Android TV app |

## 1. Upload (works from a phone browser)
1. Open your repo on github.com (it must be **Public**). Tap **Add file → Upload files**, add `index.html`, `remote.html`, `games.js`, `t2s.js`, `build_catalog.py` and `README.md`, then tap **Commit changes**.
2. Tap **Add file → Create new file**. Type the name exactly `.github/workflows/build.yml`, paste in the whole contents of `build.yml`, then tap **Commit changes**.
3. Go to **Settings → Pages**. Under Source, pick **Deploy from a branch**, then **main** and **/ (root)**, and tap **Save**.
4. Open the **Actions** tab. "Build karaoke app" runs by itself:
   - **build** makes the TV app in about 5 minutes.
   - **catalog** collects the songs, which takes 20–60 minutes the first time.

   Until the song list exists, the TV uses online search, so it works straight away.

## 2. Install on each TV
**Google TV / Android TV / Fire TV** (Prism+ and most Philips) get a real app with its own icon:
1. Install **Downloader** (by AFTVnews, free) from the TV's app store.
2. Turn on developer mode: Settings → System → About → click **Android TV OS build** 7 times.
3. Allow the install: Settings → Apps → Security & restrictions → **Unknown sources** → turn on **Downloader**.
4. Open Downloader and enter `https://github.com/OWNER/karaoke-tv/releases/download/apk/karaoke-tv.apk`, then install.
5. Open **Karaoke** from your apps. Updates to the app arrive by themselves, so you never need to reinstall.

**Philips with Saphi or Titan OS** (no Play Store): open the built-in browser, go to `https://OWNER.github.io/karaoke-tv/`, and bookmark it.

Replace OWNER with your GitHub username.

## Using it
- **TV remote:** arrows move, OK picks. In a song: OK = pause, Right = skip, Back = browse while it plays (press Back twice quickly to exit the app). During "Next up": OK starts right away, Back puts the song on hold. In "Up next", press OK twice to remove a song.
- **Phone:** scan the QR code, or open `https://OWNER.github.io/karaoke-tv/remote.html` and type the code shown on the TV. Then type your name and pick songs.
- **Phone mic:** tap **Use phone as mic** and allow the microphone. Hold the phone close to your mouth. If it squeals, lower the TV volume or move away from the TV. The phone sends raw audio straight to the TV (no phone-call codec), typically well under 0.1 s on the same Wi-Fi; the phone shows the measured delay. If the TV's browser is too old it switches to "Compatibility mode" (a WebRTC call, more delay). iPhone: while the mic is live, Control Center → Mic Mode → Standard. **⏱ Measure delay** on the phone makes the TV click and times how long it takes to come back through the mic, with a breakdown (network / TV buffer / TV speakers + phone mic). The volume slider goes to 400% (100% is already a +12 dB boost, with a soft limiter). Turn on the TV's Game mode and use the TV speakers (Bluetooth adds delay).

- **Mic effects:** on the phone, pick None (fastest), Studio (default: light compression + a little room), Echo, Reverb or Stadium.
- **Party games:** pick **Party games** at the end of the genre row on the TV (or on a phone).
  - **Guess the Song:** 5 rounds. A hidden clip plays and everyone answers on their phone. Faster correct answers score more.
  - **Song Roulette:** picks a random singer and a popular song, then queues it.
- **Party stats:** the **Party stats** chip shows songs sung tonight, top singers, the most-cheered song and game champions.
- **Chinese search:** Traditional and Simplified characters both work (周杰倫 finds 周杰伦).

## Reliable online search (optional, free)
For songs that aren't in the song list, the app searches online. For steady search, get a free YouTube API key:
1. Go to console.cloud.google.com and create a project.
2. Enable **YouTube Data API v3**.
3. Go to **Credentials → Create API key**.

No card is needed, and it allows about 100 searches a day. Paste the key in the phone remote under **Settings**.

## Add more channels or languages
Edit `CHANNELS` in `build_catalog.py`, adding a YouTube channel id (the `UC...` part of youtube.com/channel/UC...) and its language. Then run the workflow from the **Actions** tab.

## Good to know
- If updating the TV app says **App not installed**, uninstall Karaoke first, then install again. (Rarely needed: the app loads the website, so most updates need no reinstall.)
- GitHub pauses weekly jobs after 60 days with no activity in the repo. If the song list stops updating, open **Actions** and turn it back on.
- Some videos can't play outside YouTube. The app skips them automatically.
- Tests: `node tests/tv-test.js` runs the virtual TV and phone; `node tests/mic-test.js` streams a test tone from a phone page to a TV page. `python3 build_catalog.py --selftest` tests the song-title parser.
