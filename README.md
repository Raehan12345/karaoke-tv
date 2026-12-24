# Karaoke TV

A free karaoke app for smart TVs. It plays YouTube karaoke videos with the lyrics on screen. Songs line up in a queue, and a "Next up" countdown shows before each one. You drive it with the TV remote, or guests scan a QR code and add songs from their phones.

| File | What it is |
|---|---|
| `index.html` | The TV app |
| `remote.html` | The phone remote (opens from the QR code) |
| `.github/workflows/apk.yml` | Builds the installable Android TV / Google TV app for free on GitHub |

There are no paid services: GitHub Pages hosts it, GitHub Actions builds it, PeerJS links the phone, and YouTube or public Invidious servers handle search.

## 1. Upload (works from a phone browser)
1. On github.com, open your repo → **Add file → Upload files**, add `index.html` and `remote.html`, and tap **Commit changes**.
2. **Add file → Create new file**. Name it exactly `.github/workflows/apk.yml`, paste in the contents of `apk.yml`, and tap **Commit changes**.
3. **Settings → Pages**: under Source pick **Deploy from a branch**, then **main** and **/ (root)**, and tap **Save**. The repo must be **Public** for free Pages.
4. Open the **Actions** tab and wait for "Build Android TV app" to turn green (about 3–5 minutes).

## 2. Install on the TV
**Google TV / Android TV / Fire TV** (e.g. Prism+, most Philips) gets a real app with its own icon:
1. Install **Downloader** (by AFTVnews, free) from the TV's app store.
2. TV **Settings → Apps → Security & restrictions → Unknown sources** → turn on **Downloader**. On Google TV first enable developer mode: Settings → System → About → click **Android TV OS build** 7 times.
3. In Downloader, enter `https://github.com/OWNER/karaoke-tv/releases/download/apk/karaoke-tv.apk` and install.
4. Open **Karaoke** from the apps row. Delete the APK when Downloader asks.

**Philips with Saphi or Titan OS** (no Play Store): open the built-in browser, go to `https://OWNER.github.io/karaoke-tv/`, and bookmark it.

## Using it
- Arrows move, OK picks a song.
- In the player: OK = pause, Right = skip, Back = browse while the song keeps playing.
- During the "Next up" countdown: OK starts the song right away.
- Phone: scan the QR code on the TV, type your name, then search or paste a YouTube link.

## Reliable search (optional, free)
Without a key, search uses public Invidious servers, which sometimes go down. For steady search, get a free YouTube key: go to console.cloud.google.com, create a project, enable **YouTube Data API v3**, then **Credentials → Create API key**. No card is needed, and you get about 100 searches a day. Paste the key in the phone remote under **Settings**.

## Test
`node tests/tv-test.js` mocks search and checks remote navigation, the queue, the countdown and skip.
