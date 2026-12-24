# 🎤 Karaoke TV

A free karaoke app for smart TVs. It plays YouTube karaoke videos (lyrics on screen), keeps a queue with an "Up next" line, works with the TV remote's arrow keys, and lets guests scan a QR code to add songs from their phones.

- `index.html`: the TV app
- `remote.html`: the phone remote (opened from the QR code)
- `android/`: a small Android TV app that opens the TV page. GitHub builds it for you.

Everything is free: GitHub Pages hosts it, PeerJS links the phone, and YouTube (or public Invidious servers) handles search.

## Put it on your TV

**Any smart TV (Samsung, LG, Roku browser, etc.):** open the TV's web browser and go to `https://YOUR-GITHUB-NAME.github.io/karaoke-tv/`, then bookmark it.

**Android TV / Google TV / Chromecast / Fire TV (installs as a real app icon):**
1. On the TV, install **Downloader** (by AFTVnews, free) from the app store.
2. Settings → Apps → Security (on Fire TV: My Fire TV → Developer options) → allow **Downloader** to install unknown apps.
3. Open Downloader and enter `https://github.com/YOUR-GITHUB-NAME/karaoke-tv/releases/download/apk/karaoke-tv.apk`
4. Install it, open **Karaoke**, and delete the downloaded file when Downloader asks.

## Remote controls
Arrows move · OK selects · on the player: OK = pause, Right = skip, Back = browse while the song keeps playing.

## Reliable search (optional, free)
Without a key, search uses public Invidious servers, which go down sometimes. For steady search:
console.cloud.google.com → create a project → enable **YouTube Data API v3** → Credentials → Create API key. No card is needed, and you get about 100 searches a day free. Paste the key into the phone remote under **Settings**.
If search is down, guests can still paste YouTube links on the phone remote.
