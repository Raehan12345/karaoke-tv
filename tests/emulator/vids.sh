# prints VIDS=<ids>: YouTube's own embed demo (always embeddable), a famous music video, a Stingray karaoke upload (embeddable),
# and current Sing King karaoke uploads (owner blocks embedding)
pip install -q -U yt-dlp >&2 || true
SK=$(yt-dlp --flat-playlist --print id "ytsearch3:sing king karaoke" 2>/dev/null | tr '\n' ' ')
echo "VIDS=M7lc1UVf-VE fJ9rUzIMcZQ S9jEfJfzpx8 ${SK:-ifCAfAzOBJM yCXcs2B8du0}"
