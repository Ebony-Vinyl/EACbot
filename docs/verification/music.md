# Music: the player, the library and the bot's part in it

The music domain (`server/music/`) is a core domain, not a plugin: a process plugin
is never started in the packaged desktop, and the account token must not live on
the far side of a process boundary. `server/music.e2e.test.ts` is the recipe below,
written as a test.

## What the automated recipe proves

`pnpm exec vitest run server/music.e2e.test.ts` starts an isolated fixture
(`launchVerificationServer`, its own temp data directory), then drives the real
routes over HTTP:

1. Add a folder to `music.localFolders` through `PUT /api/config`, then
   `POST /api/music/library/scan`. A WAV written into the fixture's own data
   directory is indexed as a `local:` track.
2. `GET /api/music` answers a snapshot whose state is `idle` and whose
   `playbackConfirmed` is false.
3. `POST /api/music/queue` with `action: "add"` makes that track current and
   moves the revision forward.
4. A control carrying the *previous* revision answers **409** `stale_revision`.
   It was not applied.
5. `POST /api/music/control` with `action: "play"` answers `buffering` with
   `playbackConfirmed: false`: a request is not a play.
6. `POST /api/music/receipts` with `state: "playing"` is what flips
   `playbackConfirmed` to true.
7. A `failed` receipt leaves the same track current, with `failure.code` set.
   Nothing skipped to another track to hide it.
8. `POST /api/music/stream` mints a handle; fetching it with `range: bytes=0-3`
   answers **206** and the file's own first four bytes, so seeking works.
9. The EQ and the now-playing theme round-trip through their own routes.
10. An unknown music endpoint answers 404 with the usual `error.code` envelope.

## What it does not prove

- **No audio is decoded.** The browser's `<audio>` element is not in this fixture,
  so "the stream plays" is a manual check (below).
- **Kugou is not reached.** A search may answer a hit list or a typed refusal
  (`risk_control`, `unreachable`, `not_found`); the recipe accepts either and
  asserts the envelope, not the network.
- **No bot called a tool.** The tools are covered against the real player and
  store in `server/music/tools.test.ts`, and the per-turn policy in
  `server/music/rpc.test.ts`, but not through a whole agent turn.

## Manual checks on a real machine

Run the app, open **Music** in the sidebar, then:

1. **QR sign-in.** Click the account row → scan with the Kugou app → the row shows
   the nickname and the VIP tier. `GET /api/music` reports `account.loggedIn`.
2. **Playback.** Search a song, press play. The mini bar appears, the mini bar's
   progress moves, and `GET /api/music/playback` reports `playbackConfirmed: true`
   only after the bar starts moving.
3. **Quality change keeps position.** Switch 320k → flac mid-track: the track
   re-buffers from the same second.
4. **Lyrics.** Open the now-playing layer: the current line is centred and, for a
   KRC track, words highlight within the line.
5. **Desktop lyrics.** Turn on Settings → Music → desktop lyrics window, then open
   the now-playing layer: a click-through strip appears above other apps. Double
   click it to lock (dragging stops), double click again to unlock.
6. **Speech ducks music.** With music playing, make a bot speak (a voice note). The
   music drops to the configured duck volume and returns when speech ends. Pause
   it by hand while it is ducked: it must not resume.
7. **The tray.** The tray menu shows the track and Play/Pause, Next, Previous.
   A click changes the same queue the page shows.
8. **A DSF plays.** Import a folder with a `.dsf` file: it is listed, and playing
   it streams decoded 44.1 kHz PCM. A DST-compressed `.dff` is listed with the
   reason it cannot be decoded instead of failing silently.

## Where the pieces are

| Concern | File |
| --- | --- |
| Wire contract | `shared/music.ts` |
| Kugou protocol (signing, transport, login) | `server/music/kugou/*` |
| KRC/LRC lyrics | `server/music/kugou/lyrics.ts` |
| Playback state machine | `server/music/player.ts` |
| SQLite library, playlists, preferences | `server/music/store.ts` |
| Audio focus (speech vs music) | `server/music/focus.ts` |
| Local scan and tags | `server/music/local.ts` |
| Jellyfin, playlist import, DSD decode | `server/music/{jellyfin,import,dsd}.ts` |
| Stream proxy with ranges | `server/music/stream.ts` |
| Bot tools and their policy | `server/music/{tools,rpc}.ts` |
| HTTP surface | `server/routes/music.ts` |
| The page, the mini bar, six themes | `src/components/music/*` |
| Audio graph, EQ, cross-fade | `src/lib/music/engine.ts` |
| Desktop lyric strip | `electron/music-{lyrics,main}.mjs` |
| Terminal verbs | `server/headless/music.ts` |

## Following the reference project

The Kugou protocol facts (the signature salts, the play-url parameter set, the
login endpoints, the KRC decode chain) are ported from
[KugouMusic.NET](https://github.com/Linsxyx/KugouMusic.NET), which is MIT. The
translation lives in `NOTICE`. The UI is not a copy of its Avalonia XAML: the
information architecture — five main pages, the playlist groups, the six
now-playing themes, the desktop lyric strip — is reproduced on this project's own
tokens so the app's eleven skins keep working.
