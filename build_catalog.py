"""Builds catalog.json: every video of big karaoke YouTube channels, split into artist + song,
tagged with language (per channel) and genre (per artist, from the free MusicBrainz API).
Runs weekly in GitHub Actions (see .github/workflows/build.yml). Needs: pip install yt-dlp
Self-test: python3 build_catalog.py --selftest
"""
import json, re, subprocess, sys, time, urllib.parse, urllib.request
from collections import Counter
from datetime import date

# (YouTube channel id, language). Channel ids never change, unlike @handles.
# Title order ("Artist - Song" or "Song - Artist") is detected per channel automatically.
# To add a channel: find its id (youtube.com/channel/UC...) and add a line.
CHANNELS = [
    ('UCwTRjvjVge51X-ILJ4i22ew', 'English'),     # Sing King
    ('UCbqcG1rdt9LMwOJN4PyGTKg', 'English'),     # KaraFun
    ('UCYi9TC1HC_U2kaRAK6I4FSQ', 'English'),     # Stingray Karaoke
    ('UCrk8mp-ugqtAbjif6JARjlw', 'English'),     # Zoom Karaoke
    ('UCutZyApGOjqhOS-pp7yAj4Q', 'Tagalog'),     # Atomic Karaoke
    ('UCZUhx8ClCv6paFW7qi3qljg', 'Korean'),      # TJ Karaoke (TJ노래방)
    ('UC1tk9F5-MGXEq4LWnjmrtpA', 'Japanese'),    # カラオケ歌っちゃ王
    ('UCYoyJMIAbcQtZCi04rRfknQ', 'Indonesian'),  # Gitaris Laperan
    ('UC_0qDCGSHbJ1jtyymix5nlw', 'Indonesian'),  # eRs Musik
    ('UCoBZ9GbKwnNrGDAGLj9C8gg', 'Cantonese'),   # Mr.Alan
]
MAX_PER_CHANNEL = 15000  # newest first; keeps catalog.json small enough for TVs
TOP_ARTISTS_FOR_GENRE = 400  # MusicBrainz allows ~1 request/second
GENRES = [  # first matching MusicBrainz tag wins, checked in this order
    ('k-pop', 'K-Pop'), ('j-pop', 'J-Pop'), ('mandopop', 'C-Pop'), ('cantopop', 'C-Pop'), ('c-pop', 'C-Pop'),
    ('bollywood', 'Bollywood'), ('filmi', 'Bollywood'), ('reggaeton', 'Latin'), ('latin', 'Latin'),
    ('country', 'Country'), ('hip hop', 'Hip Hop'), ('rap', 'Hip Hop'), ('r&b', 'R&B'), ('soul', 'R&B'),
    ('musical', 'Musicals & Movies'), ('soundtrack', 'Musicals & Movies'), ('show tunes', 'Musicals & Movies'),
    ('metal', 'Rock'), ('punk', 'Rock'), ('rock', 'Rock'), ('disco', 'Dance'), ('dance', 'Dance'),
    ('electronic', 'Dance'), ('house', 'Dance'), ('jazz', 'Jazz'), ('blues', 'Jazz'), ('reggae', 'Reggae'),
    ('folk', 'Folk'), ('pop', 'Pop'),
]
UA = 'KaraokeTV-catalog/1.0 (open-source karaoke app)'


def split(title):
    """'Ed Sheeran - Perfect (Karaoke Version)' -> ('Ed Sheeran', 'Perfect') as (left, right); None if not a song title."""
    style = re.search(r"(?i)^(.*?)\s*[(\[]?\s*in the style of\s+['\"]?([^)\]'\"]+)", title)
    if style:                                                     # "Perfect (In the Style of 'Ed Sheeran')"
        return (style.group(1).strip(' -'), style.group(2).strip()) if style.group(1).strip(' -') else None
    t = re.split(r'\s[|｜]', title)[0]                          # "Perfect - Ed Sheeran | Karaoke Version | KaraFun"
    t = re.sub(r'[(\[（【][^)\]）】]*[)\]）】]', ' ', t)            # (Karaoke Version), [TJ노래방], 【カラオケ】
    t = re.sub(r'(?i)\b(karaoke|instrumental|ktv)\b.*$', '', t)  # "... - Karaoke Version from Zoom Karaoke"
    t = re.sub(r'(?i)\b((fe)?male|lower|higher|low|high)\s+key\b.*$', '', t)  # "... FEMALE KEY"
    parts = [re.sub(r'\s+', ' ', p.strip(' -–—:"')) for p in re.split(r'\s[-–—/]\s', ' ' + t + ' ')]
    parts = [p for p in parts if p]
    return (parts[0], parts[1]) if len(parts) >= 2 else None


def orient(pairs):
    """Artists repeat across a channel's videos, song names mostly don't: the side with fewer distinct values is the artist.
    Returns True if titles are 'Artist - Song'."""
    left = len(set(l.lower() for l, r in pairs))
    right = len(set(r.lower() for l, r in pairs))
    return left <= right


def genre_of(artist):
    url = 'https://musicbrainz.org/ws/2/artist/?fmt=json&limit=1&query=' + urllib.parse.quote('artist:"%s"' % artist)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=20) as r:
            hits = json.load(r).get('artists', [])
    except Exception as e:
        print('  musicbrainz failed for', artist, e)
        return None
    if not hits or hits[0].get('score', 0) < 90:
        return ''
    tags = [t['name'].lower() for t in sorted(hits[0].get('tags', []), key=lambda t: -t.get('count', 0))]
    for tag in tags:
        for key, name in GENRES:
            if key in tag:
                return name
    return ''


def main():
    songs, seen = [], set()
    for cid, lang in CHANNELS:
        try:
            out = subprocess.run(['yt-dlp', '--flat-playlist', '--ignore-errors', '--playlist-end', str(MAX_PER_CHANNEL),
                                  '--print', '%(id)s\t%(title)s', 'https://www.youtube.com/channel/%s/videos' % cid],
                                 capture_output=True, text=True, timeout=1800).stdout
        except Exception as e:
            print(cid, 'failed:', e)
            continue
        rows = []
        for line in out.splitlines():
            vid, _, title = line.partition('\t')
            pair = split(title)
            if len(vid) == 11 and vid not in seen and pair:
                seen.add(vid)
                rows.append((vid, pair))
        artist_first = orient([p for _, p in rows])
        for vid, (l, r) in rows:
            songs.append([vid, l, r, lang] if artist_first else [vid, r, l, lang])
        print('%s (%s): %d songs, %s' % (cid, lang, len(rows), 'Artist - Song' if artist_first else 'Song - Artist'))
    if len(songs) < 100:
        sys.exit('Only %d songs found (YouTube may be blocking the runner) - keeping the old catalog.' % len(songs))

    try:
        old = json.load(open('catalog.json', encoding='utf-8')).get('genres', {})
    except Exception:
        old = {}
    counts = Counter(s[1].lower() for s in songs)
    genres = {}
    for artist, _ in counts.most_common(TOP_ARTISTS_FOR_GENRE):
        g = old.get(artist)
        if g is None:
            g = genre_of(artist)
            time.sleep(1.1)
        if g:
            genres[artist] = g
    json.dump({'updated': str(date.today()), 'songs': songs, 'genres': genres},
              open('catalog.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print('catalog.json: %d songs, %d artists with genre' % (len(songs), len(genres)))


def selftest():
    cases = [
        ('Ed Sheeran - Perfect (Karaoke Version)', ('Ed Sheeran', 'Perfect')),
        ('Perfect - Ed Sheeran | Karaoke Version | KaraFun', ('Perfect', 'Ed Sheeran')),
        ('Ed Sheeran - Perfect - Karaoke Version from Zoom Karaoke', ('Ed Sheeran', 'Perfect')),
        ("Perfect (In the Style of 'Ed Sheeran')", ('Perfect', 'Ed Sheeran')),
        ("Journey - Don't Stop Believin' [Karaoke Version]", ('Journey', "Don't Stop Believin'")),
        ('周杰伦 Jay Chou - 晴天 【KTV】', ('周杰伦 Jay Chou', '晴天')),
        ('[TJ노래방] 포장마차 - 황인욱 / TJ Karaoke', ('포장마차', '황인욱')),
        ('【カラオケ】アイドル / YOASOBI', ('アイドル', 'YOASOBI')),
        ('IKAW LANG ANG AKING MAHAL - Brownman Revival (HD Karaoke)', ('IKAW LANG ANG AKING MAHAL', 'Brownman Revival')),
        ('Sekuat Hatimu - Last Child (Karaoke) FEMALE KEY', ('Sekuat Hatimu', 'Last Child')),
        ('Top 50 karaoke hits compilation', None),
        ('Sing King Live Stream', None),
    ]
    for title, want in cases:
        got = split(title)
        assert got == want, (title, got, want)
    song_first = [('Perfect', 'Ed Sheeran'), ('Shape of You', 'Ed Sheeran'), ('Hello', 'Adele'), ('Skyfall', 'Adele')]
    assert orient(song_first) is False and orient([(r, l) for l, r in song_first]) is True
    print('selftest ok')


if __name__ == '__main__':
    selftest() if '--selftest' in sys.argv else main()
