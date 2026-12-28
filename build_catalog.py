"""Builds catalog.json: every video of big karaoke YouTube channels, split into artist + song,
tagged with language (per channel) and genre (per artist, from the free MusicBrainz API).
Runs weekly in GitHub Actions (see .github/workflows/build.yml). Needs: pip install yt-dlp
Self-test: python3 build_catalog.py --selftest
"""
import json, os, re, subprocess, sys, time, urllib.error, urllib.parse, urllib.request
from collections import Counter
from datetime import date

# (YouTube channel id or @handle, language[, keep only titles containing this text]).
# Channel ids never change, unlike @handles: prefer ids. Title order ("Artist - Song" or "Song - Artist")
# is detected per channel automatically. To add a channel, add a line.
# (channel id or @handle, language, required word in title or None, title order: 'as' = Artist - Song, 'sa' = Song - Artist)
# Orders were checked against real titles; leave it None to auto-detect for a new channel.
CHANNELS = [
    # not Sing King (UCwTRjvjVge51X-ILJ4i22ew): it blocks playback on other sites, so every song fails with error 150
    ('UCbqcG1rdt9LMwOJN4PyGTKg', 'English', None, 'sa'),     # KaraFun
    ('UCYi9TC1HC_U2kaRAK6I4FSQ', 'English', None, 'as'),     # Stingray Karaoke
    ('UCrk8mp-ugqtAbjif6JARjlw', 'English', None, 'as'),     # Zoom Karaoke
    ('UCutZyApGOjqhOS-pp7yAj4Q', 'Tagalog', None, 'sa'),     # Atomic Karaoke
    ('UCZUhx8ClCv6paFW7qi3qljg', 'Korean', None, 'sa'),      # TJ Karaoke (TJ노래방)
    ('UC1tk9F5-MGXEq4LWnjmrtpA', 'Japanese', None, 'sa'),    # カラオケ歌っちゃ王
    ('UCYoyJMIAbcQtZCi04rRfknQ', 'Indonesian', None, 'sa'),  # Gitaris Laperan
    ('UC_0qDCGSHbJ1jtyymix5nlw', 'Indonesian', None, 'sa'),  # eRs Musik
    ('UCoBZ9GbKwnNrGDAGLj9C8gg', 'Cantonese', 'KTV', 'as'),   # Mr.Alan
    ('@KARAOKE_KTV', 'Mandarin', None, 'as'),                # K歌大聯盟KTV, official Rock Records 滾石 KTV channel
    ('UCNlVlzpx9R0tet2YMudyLlg', 'Mandarin', None, 'as'),    # K歌總冠軍KTV (sister channel; some 台語 too)
    ('UCd7PrpU3WR60jMEZu4rCqzg', 'Hokkien', 'KTV', 'as'),  # 豪記唱片 HCM Music: mixes plain MVs with "(官方KTV版)"
    ('UCadlyNOsjdbdSzjKsnp07iQ', 'Mandarin', None, 'as'),    # 華語高清KTV音樂, mainland pop
]
MAX_PER_CHANNEL = 15000  # newest first; keeps catalog.json small enough for TVs
CHANNEL_TIMEOUT = 600    # seconds; a stuck channel keeps what it got so far, the rest still run
TOP_ARTISTS_FOR_GENRE = 400  # MusicBrainz allows ~1 request/second
GENRES = [  # first matching MusicBrainz tag wins, checked in this order
    ('k-pop', 'K-Pop'), ('j-pop', 'J-Pop'), ('mandopop', 'C-Pop'), ('cantopop', 'C-Pop'), ('c-pop', 'C-Pop'),
    ('hokkien', 'C-Pop'), ('taiwanese', 'C-Pop'), ('chinese', 'C-Pop'),
    ('bollywood', 'Bollywood'), ('filmi', 'Bollywood'), ('reggaeton', 'Latin'), ('latin', 'Latin'),
    ('country', 'Country'), ('hip hop', 'Hip Hop'), ('rap', 'Hip Hop'), ('r&b', 'R&B'), ('soul', 'R&B'),
    ('musical', 'Musicals & Movies'), ('soundtrack', 'Musicals & Movies'), ('show tunes', 'Musicals & Movies'),
    ('metal', 'Rock'), ('punk', 'Rock'), ('rock', 'Rock'), ('disco', 'Dance'), ('dance', 'Dance'),
    ('electronic', 'Dance'), ('house', 'Dance'), ('jazz', 'Jazz'), ('blues', 'Jazz'), ('reggae', 'Reggae'),
    ('folk', 'Folk'), ('singer/songwriter', 'Folk'), ('alternative', 'Rock'), ('pop', 'Pop'),
]
# MusicBrainz asks for a contact URL in the User-Agent; GitHub Actions sets GITHUB_REPOSITORY
UA = 'KaraokeTV-catalog/1.1 ( https://github.com/%s )' % os.environ.get('GITHUB_REPOSITORY', 'karaoke-tv')
JUNK = re.compile(r'(?i)#shorts|\b(non-?stop|compilation|playlist|top \d+|live ?stream|full album|megamix|trailer|teaser)\b')
HAN = '\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff'  # Chinese characters


def split(title):
    """'Ed Sheeran - Perfect (Karaoke Version)' -> ('Ed Sheeran', 'Perfect') as (left, right); None if not a song title."""
    if JUNK.search(title):                                      # "Top 50 Karaoke Hits - Nonstop", "#shorts"
        return None
    style = re.search(r"(?i)^(.*?)\s*[(\[]?\s*in the style of\s+['\"]?([^)\]'\"]+)", title)
    if style:                                                     # "Perfect (In the Style of 'Ed Sheeran')"
        return (style.group(1).strip(' -'), style.group(2).strip()) if style.group(1).strip(' -') else None
    t = re.sub(r'(?i)^\s*(karaoke|ktv)\b\s*[:|\-–]?\s*', '', title)  # "KARAOKE: Song - Artist", "Karaoke Kisinan 2 - Masdddho"
    t = re.split(r'\s[|｜]|♫|❤', t)[0]                          # "Perfect - Ed Sheeran | Karaoke Version | KaraFun"
    t = re.sub(r'[(\[（【][^)\]）】]*[)\]）】]', ' ', t)            # (Karaoke Version), [TJ노래방], 【カラオケ】
    t = re.sub(r'(^|\s)@\S+', ' ', t).replace('#', ' ')          # "@channel", "#江美麗-沁心"
    t = re.sub('[「」『』]|的複本', ' ', t)                          # "「周慧敏 - 如果你知我苦衷」的複本"
    t = re.sub(r'(?i)\bwith lyrics( on screen)?\b.*$', '', t)      # "... with Lyrics On Screen" (Zoom)
    t = re.sub(r'(?i)\b(1080p|720p|4k|60 ?fps|hd)\b', ' ', t)      # "1080p HD"
    t = re.sub(r'(?i)\bnada\s+(pria|wanita|cowok|cewek|rendah|tinggi)\b', ' ', t)  # Indonesian male/female key
    if re.search('[%s\u3040-\u30ff]' % HAN, t) and not re.search(r'\s[-–—]\s|[%s]-[%s]' % (HAN, HAN), t):  # "You and Me and Time/松田聖子"; not duets "周杰倫/費玉清 - 千里之外"
        t = re.sub(r'\s*/\s*', ' / ', t)
    # not \b: 原 in "KTV原版" is a word character too
    t = re.sub(r'(?i)(?<![a-z])(karaoke|instrumental|ktv)(?![a-z]).*$', '', t)  # "... - Karaoke Version from Zoom Karaoke"
    t = re.sub(r'(?i)\b((fe)?male|lower|higher|low|high)\s+key\b.*$', '', t)  # "... FEMALE KEY"
    t = re.sub(r'(?<=[%s])-(?=[%s])' % (HAN, HAN), ' - ', t)     # "陳雷-歡喜就好"
    t = re.sub(r'\b([A-Z]{1,3}) ?/ ?([A-Z]{1,3})\b', r'\1/\2', t)  # band names "AC / DC", not a separator
    parts = [re.sub(r'\s+', ' ', p.strip(' -–—:"')) for p in re.split(r'\s[-–—/]\s', ' ' + t + ' ')]
    parts = [p for p in parts if p]
    if len(parts) == 1:                                          # "陳淑樺 李宗盛 你走你的路": artist(s), last word = song
        m = re.match(r'^(.*[%s].*) ([%s]+)$' % (HAN, HAN), parts[0])
        parts = list(m.groups()) if m else parts
    if len(parts) < 2 or max(len(parts[0]), len(parts[1])) > 100:
        return None
    return parts[0], parts[1]


def orient(pairs, known=()):
    """True if titles are 'Artist - Song'. A channel with many rows: artists repeat, song names mostly don't, so the
    side with fewer distinct values is the artist. Few rows: prefer the side that matches artists of other channels."""
    left = set(l.lower() for l, r in pairs)
    right = set(r.lower() for l, r in pairs)
    if len(pairs) < 30 and known:
        hl, hr = len(left & known), len(right & known)
        if hl != hr:
            return hl > hr
    return len(left) <= len(right)


def lead_artist(artist):
    """'Ed Sheeran feat. Beyonce' -> 'Ed Sheeran' (the genre is the lead artist's)"""
    return re.split(r'(?i)\s+(?:feat\.?|ft\.?|featuring)\s+', artist)[0].strip()


def map_genre(text):
    """'Hip-Hop/Rap' -> 'Hip Hop'; '' if none of our genres match"""
    text = text.lower()
    for key, name in GENRES:
        if key in text:
            return name
    return ''


def genre_itunes(artist):
    """Genre from Apple's free iTunes Search API (no key; ~20 requests/minute). '' unknown, None unreachable."""
    name = lead_artist(artist)
    url = 'https://itunes.apple.com/search?entity=musicArtist&limit=1&term=' + urllib.parse.quote(name)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=20) as r:
                hits = json.load(r).get('results', [])
            break
        except urllib.error.HTTPError as e:
            if e.code not in (403, 429, 500, 502, 503, 504):
                return None
            time.sleep(20 * (attempt + 1))  # rate limited: back off
        except Exception:
            return None
    else:
        return None
    norm = lambda x: re.sub(r'\W+', '', x.lower())
    if not hits or norm(hits[0].get('artistName', '')) != norm(name):  # a different artist with a similar name
        return ''
    return map_genre(hits[0].get('primaryGenreName', ''))


def genre_of(artist):
    """iTunes first (reliable from GitHub's runners), MusicBrainz as backup. '' unknown, None if neither answered."""
    g = genre_itunes(artist)
    if g:
        return g
    m = genre_mb(artist)
    return g if m is None else m  # '' from iTunes still counts as an answer


def genre_mb(artist):
    """Genre name, '' if MusicBrainz knows none, None if MusicBrainz could not be reached."""
    q = 'artist:"%s"' % re.sub(r'(["\\])', r'\\\1', lead_artist(artist))
    url = 'https://musicbrainz.org/ws/2/artist/?fmt=json&limit=1&query=' + urllib.parse.quote(q)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=20) as r:
                hits = json.load(r).get('artists', [])
            break
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504):
                print('  musicbrainz failed for', artist, e)
                return None
            time.sleep(5 * (attempt + 1))  # rate limited / busy: back off and retry
        except Exception as e:
            print('  musicbrainz failed for', artist, e)
            return None
    else:
        return None
    if not hits or hits[0].get('score', 0) < 90:
        return ''
    tags = [t['name'].lower() for t in sorted(hits[0].get('tags', []), key=lambda t: -t.get('count', 0))]
    for tag in tags:
        if map_genre(tag):
            return map_genre(tag)
    return ''


def fetch(cid):
    """'id<TAB>title' lines of a channel's videos; partial output if yt-dlp is slow, '' if it fails."""
    url = 'https://www.youtube.com/%s/videos' % (cid if cid.startswith('@') else 'channel/' + cid)
    cmd = ['yt-dlp', '--flat-playlist', '--ignore-errors', '--socket-timeout', '30', '--extractor-retries', '3',
           '--playlist-end', str(MAX_PER_CHANNEL), '--print', '%(id)s\t%(title)s', url]
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=CHANNEL_TIMEOUT).stdout
    except subprocess.TimeoutExpired as e:
        print(cid, 'timed out, keeping what it got')
        out = e.stdout or b''
        return out.decode('utf-8', 'replace') if isinstance(out, bytes) else out
    except Exception as e:
        print(cid, 'failed:', e)
        return ''


def assemble(channel_rows):
    """[(lang, [(vid, (left, right))])] -> songs [[id, artist, song, lang]]: oriented, one spelling per artist,
    one video per artist+song (the first channel listed wins)."""
    channel_rows = [(c + (None,))[:3] for c in channel_rows]
    known = set()
    for _, rows, order in channel_rows:
        if order or len(rows) >= 30:
            first = order == 'as' if order else orient([p for _, p in rows])
            known |= set((l if first else r).lower() for _, (l, r) in rows)
    raw = []
    for lang, rows, order in channel_rows:
        first = order == 'as' if order else orient([p for _, p in rows], known)
        raw += [[vid, l, r, lang] if first else [vid, r, l, lang] for vid, (l, r) in rows]
    # "ED SHEERAN" and "Ed Sheeran" -> the most common spelling, preferring one that isn't all capitals
    forms = Counter(s[1] for s in raw)
    best = {}
    for form, n in forms.items():
        k, cur = form.lower(), best.get(form.lower())
        if cur is None or (form.isupper(), -n) < (cur.isupper(), -forms[cur]):
            best[k] = form
    songs, seen = [], set()
    for vid, artist, song, lang in raw:
        artist = best[artist.lower()]
        key = (artist.lower(), re.sub(r'\W+', '', song.lower()) or song)
        if key not in seen:
            seen.add(key)
            songs.append([vid, artist, song, lang])
    return songs


# Asian-language karaoke channels: the language says the genre (MusicBrainz rarely tags these artists, and asking costs 1 s each)
LANG_GENRE = {'Korean': 'K-Pop', 'Japanese': 'J-Pop', 'Mandarin': 'C-Pop', 'Cantonese': 'C-Pop', 'Hokkien': 'C-Pop'}


def add_genres(songs, cache):
    """{artist lower: genre}: language genre for Asian channels, MusicBrainz (cached) for the most-sung other artists."""
    langs = {}
    for s in songs:
        langs.setdefault(s[1].lower(), Counter())[s[3]] += 1
    genres = {a: LANG_GENRE[c.most_common(1)[0][0]] for a, c in langs.items() if c.most_common(1)[0][0] in LANG_GENRE}
    counts = Counter(s[1].lower() for s in songs)
    fails = 0
    for artist, _ in [x for x in counts.most_common() if x[0] not in genres][:TOP_ARTISTS_FOR_GENRE]:
        g = cache.get(artist)
        if g is None and fails < 10:  # MusicBrainz down / refusing this runner: stop asking after 10 failures in a row
            g = genre_of(artist)
            fails = fails + 1 if g is None else 0
            time.sleep(3.1)  # iTunes allows ~20 requests a minute
        if g:
            genres[artist] = g
    return genres


def main():
    try:
        old = json.load(open('catalog.json', encoding='utf-8'))
    except Exception:
        old = {}
    channel_rows, seen = [], set()
    for ch in CHANNELS:
        cid, lang, must, order = (tuple(ch) + (None, None))[:4]
        rows = []
        for line in fetch(cid).splitlines():
            vid, _, title = line.partition('\t')
            if must and must.lower() not in title.lower():
                continue
            pair = split(title)
            if len(vid) == 11 and vid not in seen and pair:
                seen.add(vid)
                rows.append((vid, pair))
        channel_rows.append((lang, rows, order))
        print('%s (%s): %d songs' % (cid, lang, len(rows)))
    songs = assemble(channel_rows)
    floor = max(100, len(old.get('songs', [])) // 2)  # a mostly-failed run must not wipe a good catalog
    if len(songs) < floor:
        sys.exit('Only %d songs found (YouTube may be blocking the runner) - keeping the old catalog.' % len(songs))

    genres = add_genres(songs, old.get('genres', {}))
    with open('catalog.json.tmp', 'w', encoding='utf-8') as f:  # write then rename: a crash never leaves half a file
        json.dump({'updated': str(date.today()), 'songs': songs, 'genres': genres}, f, ensure_ascii=False, separators=(',', ':'))
    os.replace('catalog.json.tmp', 'catalog.json')
    print('catalog.json: %d songs, %d artists with genre' % (len(songs), len(genres)))


def selftest():
    cases = [
        ('Shoot to Thrill - AC / DC', ('Shoot to Thrill', 'AC/DC')), ('AC/DC - Hells Bells', ('AC/DC', 'Hells Bells')),
        ('Ed Sheeran - Perfect (Karaoke Version)', ('Ed Sheeran', 'Perfect')),
        ('Perfect - Ed Sheeran | Karaoke Version | KaraFun', ('Perfect', 'Ed Sheeran')),
        ('Ed Sheeran - Perfect - Karaoke Version from Zoom Karaoke', ('Ed Sheeran', 'Perfect')),
        ("Perfect (In the Style of 'Ed Sheeran')", ('Perfect', 'Ed Sheeran')),
        ("Journey - Don't Stop Believin' [Karaoke Version]", ('Journey', "Don't Stop Believin'")),
        ('周杰伦 Jay Chou - 晴天 【KTV】', ('周杰伦 Jay Chou', '晴天')),
        ('[TJ노래방] 포장마차 - 황인욱 / TJ Karaoke', ('포장마차', '황인욱')),
        ('[TJ노래방] 너의 모든 순간', None),  # Korean song name with spaces: no CJK space split
        ('【カラオケ】アイドル / YOASOBI', ('アイドル', 'YOASOBI')),
        ('IKAW LANG ANG AKING MAHAL - Brownman Revival (HD Karaoke)', ('IKAW LANG ANG AKING MAHAL', 'Brownman Revival')),
        ('Sekuat Hatimu - Last Child (Karaoke) FEMALE KEY', ('Sekuat Hatimu', 'Last Child')),
        ('Adele - Hello (Karaoke Version) [Lower Key]', ('Adele', 'Hello')),
        ('Calvin Harris feat. Rihanna - This Is What You Came For (Karaoke)', ('Calvin Harris feat. Rihanna', 'This Is What You Came For')),
        ('KARAOKE: Bohemian Rhapsody - Queen', ('Bohemian Rhapsody', 'Queen')),
        ('Ed Sheeran - Perfect #shorts', None),
        ('Top 50 karaoke hits compilation', None),
        ('Best Karaoke Songs - Nonstop Playlist', None),
        ('Sing King Live Stream', None),
        ('Sing King Live', None),
        # Mandarin / Hokkien KTV channels
        ('潘越雲 野百合也有春天 【KTV導唱字幕】', ('潘越雲', '野百合也有春天')),
        ('陳淑樺 李宗盛 你走你的路【KTV導唱字幕】', ('陳淑樺 李宗盛', '你走你的路')),
        ('【ROCK KTV】 #江美麗-沁心【KTV導唱字幕】', ('江美麗', '沁心')),
        ('陳雷-歡喜就好【KTV導唱字幕】', ('陳雷', '歡喜就好')),
        ('蔡義德-心頭肉(官方KTV版)', ('蔡義德', '心頭肉')),
        ('陳隨意VS唐儷-今生只為你(官方KTV版)', ('陳隨意VS唐儷', '今生只為你')),
        ('程响 - 四季予你（高清1080P）KTV原版', ('程响', '四季予你')),
        ('黄霄云 - 星辰大海（高清1080P）KTV版', ('黄霄云', '星辰大海')),
        ('黄霄云 - 星辰大海 ♫ 動態歌詞', ('黄霄云', '星辰大海')),
        ('黄霄云 - 星辰大海 ❤️ 好聽', ('黄霄云', '星辰大海')),
        ('晴天', None),
    ]
    cases += [
        ('Mystify - INXS | Karaoke Version | KaraFun', ('Mystify', 'INXS')),
        ('Sombr - Back To Friends (Karaoke Version) with Lyrics On Screen', ('Sombr', 'Back To Friends')),
        ('【カラオケ】You and Me and Time/松田聖子', ('You and Me and Time', '松田聖子')),
        ('【ガイドなし】You and Me and Time/松田聖子【カラオケ】', ('You and Me and Time', '松田聖子')),
        ('Karaoke Kisinan 2 Nada Pria - Masdddho (Karaoke Dangdut Tanpa Vocal)', ('Kisinan 2', 'Masdddho')),
        ('「周慧敏 - 如果你知我苦衷 KTV (On Vocal) (Upscale 1080P 60FPS)」的複本', ('周慧敏', '如果你知我苦衷')),
        ('陳思安 - 傷心尾班車【KTV導唱字幕】1080p HD', ('陳思安', '傷心尾班車')),
        ('[TJ노래방] 수채화(Band Ver.) - 강다니엘 / TJ Karaoke', ('수채화', '강다니엘')),
        ('AC/DC - Back In Black (Karaoke Version)', ('AC/DC', 'Back In Black')),
        ('周杰倫/費玉清 - 千里之外【KTV】', ('周杰倫/費玉清', '千里之外')),
        ('張學友/鄺美雲-我的心只有你沒有他', ('張學友/鄺美雲', '我的心只有你沒有他')),
        ('AC/DC - 背叛', ('AC/DC', '背叛')),
    ]
    assert map_genre('Hip-Hop/Rap') == 'Hip Hop' and map_genre('R&B/Soul') == 'R&B' and map_genre('Alternative') == 'Rock' and map_genre('Pop') == 'Pop' and map_genre('Spoken Word') == ''
    g = add_genres([['a', 'IU', 'x', 'Korean'], ['b', 'IU', 'y', 'Korean'], ['c', 'Adele', 'z', 'English']], {'adele': 'Pop'})
    assert g == {'iu': 'K-Pop', 'adele': 'Pop'}, g
    for title, want in cases:
        got = split(title)
        assert got == want, (title, got, want)
    song_first = [('Perfect', 'Ed Sheeran'), ('Shape of You', 'Ed Sheeran'), ('Hello', 'Adele'), ('Skyfall', 'Adele')]
    assert orient(song_first) is False and orient([(r, l) for l, r in song_first]) is True
    # few rows, all distinct: decided by artists known from other channels
    assert orient([('Hello', 'Adele'), ('Yellow', 'Coldplay')], {'adele', 'coldplay'}) is False
    big = [('v%010d' % i, ('Song %d' % i, 'Artist %d' % (i % 5))) for i in range(40)]  # song-first, 40 rows
    rows = assemble([('English', big + [('dupdupdup01', ('Song 0', 'ARTIST 0'))]),
                     ('English', [('aaaaaaaaaaa', ('ARTIST 1', 'song 1!')), ('bbbbbbbbbbb', ('Artist 3', 'New One'))])])
    assert len(rows) == 41, len(rows)                                   # both duplicates of "Song 0"/"Song 1" dropped
    assert ['bbbbbbbbbbb', 'Artist 3', 'New One', 'English'] in rows     # small channel oriented artist-first via known artists
    assert all(r[1] != 'ARTIST 0' for r in rows)                        # one spelling per artist
    assert lead_artist('Ed Sheeran ft. Beyonce') == 'Ed Sheeran'
    assert all(len(ch) in (2, 3, 4) and (len(ch) < 4 or ch[3] in ('as', 'sa', None)) and (ch[0].startswith('UC') or ch[0].startswith('@')) for ch in CHANNELS)
    print('selftest ok')


if __name__ == '__main__':
    if '--selftest' in sys.argv:
        selftest()
    elif '--genres-only' in sys.argv:  # refresh genres of the existing catalog.json without re-reading YouTube
        cat = json.load(open('catalog.json', encoding='utf-8'))
        cat['genres'] = add_genres(cat['songs'], cat.get('genres', {}))
        with open('catalog.json.tmp', 'w', encoding='utf-8') as f:
            json.dump(cat, f, ensure_ascii=False, separators=(',', ':'))
        os.replace('catalog.json.tmp', 'catalog.json')
        print('genres:', len(cat['genres']))
    else:
        main()
