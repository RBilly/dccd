# dccd (shown in the app as PackRate) — headless DCC/XDCC download manager

Go single binary in Docker on a NAS; web UI for remote control.
Single user, password from `DCCD_PASSWORD`. Sessions in memory, 1 h, renewed (new token) by the page on user activity at most every 10 min; idle = logged out, SSE stream closes so the page shows login. Downloads never depend on a session. Wrong passwords: 3 free per address (IPv6 per /64), then 1 s doubling up to 15 min. SameSite=Strict + Origin check, CSP + no framing. IRC passwords are write-only (state only says whether one is saved; empty on save keeps it).
State in one `state.json` (networks, downloads, settings), atomic rewrite, saved every 5s when dirty.
Settings (limits, timeouts) editable in the UI, applied live. Download folder only from DCCD_DOWNLOADS (Docker: the /downloads mount); the UI shows it read-only.
Web UI: `web/` React + shadcn/ui (radix-nova) + Tailwind + lucide-react, built by Vite into
`cmd/dccd/ui/dist` and embedded with go:embed. Mobile-first (bottom nav + drawers), follows OS dark mode.
Build: `cd web && npm ci && npm run build`, then `go build ./cmd/dccd`. Dev: `npm run dev` proxies /api to :8080.
IRC via `github.com/lrstanley/girc`.

## Scope v1
- Networks: autoconnect, reconnect w/ backoff, SASL/NickServ. Two channel lists: bot channels (where bots listen; joined on
  connect; a pack queued from search or a link adds its channel) and join-first channels (required by some networks before
  any bot sends; joined first, requests wait for them, at most 30 s after connect). Joining a channel for a request waits for
  the server to confirm it, then 5 s, before asking the bot.
- `irc://host[:port]/channel` links: web UI calls `navigator.registerProtocolHandler("irc", "/open?url=%s")`
  (needs HTTPS). Unknown network → prefilled "add network" form.
- XDCC requests (`xdcc send #N`), bot queue tracking, `xdcc remove` on cancel.
- Resume (DCC RESUME/ACCEPT) + auto-retry with exponential backoff, stall timeout.
- Out of v1: passive DCC, post-processing, packlist search, multi-user.

## Security rules
- Auto-accept only offers matching a pending request (network + bot nick). Others are dropped and logged (approval list: later).
- Filenames via `dcc.SafeName`; writes confined to download dir; `.part` then rename, never overwrite.
- Reject transfers exceeding announced size. (No free-disk precheck: a full disk fails the transfer, .part kept.)

## Download states
queued → requested → (bot_queued) → offered → (resuming) → transferring → done
failures → retry_wait → requested | failed; cancelled from queued/transferring.
One active request per bot; global parallel limit.

## Layout
- `dcc/` DCC parse/transfer/resume (done, tested)
- `irc/` network manager · `queue/` scheduler + XDCC flow (all done, tested)
- `cmd/dccd/` main.go (wiring, state.json, console log), web.go (API, auth, SSE, SPA serving) — done, tested
- `web/` React UI (screens: downloads + detail/add drawers, networks + form drawer + console, settings, search, login).
  Desktop (lg ≥1024px): sidebar, list + detail panel, drawers from the right.
  Console: no tab; opens for one network (card, sidebar) or straight into a channel (channel chip). Phones: bottom sheet;
  desktop: large centered dialog. Per-target view (server / channel / user); channel logs kept separately, 300 lines each, memory only.

## Build order
1. ~~DCC core~~ 2. ~~IRC network manager~~ 3. ~~queue + XDCC flow~~ 4. ~~state + web UI + auth~~ 5. ~~irc:// handler, TLS, Docker~~

## Run (Docker)
`compose.yml` runs the published image (ghcr.io/rbilly/dccd, built by .github/workflows/image.yml for amd64+arm64; see README): put `DCCD_PASSWORD=...` in `.env`, set `user:` to the owner of `./data` and the
downloads folder (`DOWNLOADS=/volume1/downloads` in `.env`), `docker compose up -d`.
Image: static binary with the UI embedded + CA certs on `scratch`, ~12 MB, runs as non-root on a read-only root fs.
Cross-build for an ARM NAS: `docker buildx build --platform linux/arm64 -t dccd .` (no emulation; Go cross-compiles).
Only outbound connections are needed (active DCC: dccd connects to the bot), so only the web port is published.

## irc:// links
Settings has "Open irc:// links in PackRate" (`registerProtocolHandler` for irc and ircs → `/open?url=%s`, under the base path).
Browsers require HTTPS (or localhost); over plain http:// Chrome hides the API entirely, so the card explains the fix
(TLS, or Chrome flag unsafely-treat-insecure-origin-as-secure). A paste box works everywhere, phones included. Set `DCCD_TLS_CERT`/`DCCD_TLS_KEY`, or put dccd behind a reverse proxy
that sends `X-Forwarded-Proto: https` (keeps the session cookie `Secure`). Desktop browsers only; mobile Chrome lacks the API.
Use case: click the connect link on xdcc.eu (server + channel, no pack). Known host: the channel is added and joined live
without asking (channel-only edits never reconnect; a disconnected network is connected), then Add packs opens with that
network and channel, ready for the pasted `/msg Bot xdcc send #N` line. Unknown host: prefilled add-network form
("Add and join"), then Add packs. The click is a cross-site navigation, but the page itself needs no cookie and its API
calls are same-site, so SameSite=Strict keeps you logged in.

## Search
`search/` queries xdcc.eu (`search.php?searchkey=`, HTML table, max 1000 rows) server-side via `GET /api/search?q=`;
the browser never talks to the indexer. Rows without a server are dropped (can't be downloaded).
UI: Search tab, sort by gets/size/name, "only my networks" (matched by server host). Get queues the pack, joining
its channel first; unknown server opens the add-network form prefilled (TLS 6697 guessed, your usual nick) and queues
after saving. Next sources: channel announcements, bot packlists.
Rows show name, size and (if known) your network with its connected dot; tapping one opens the details and Get.

## Posters
Once a download's file name is known (from the search result at queue time, else from the bot's DCC offer),
`search.Title` guesses title + year from the release name (video extensions only) and `search.Poster` asks IMDb's
public suggestion endpoint (no key; unofficial, swap for TMDB with a key if it breaks). The 300px image URL is stored
on the download (`Poster`) and loaded by the browser directly. Once per download and name per run.

## Notifications
A download turning done shows a toast on the open page. Other browsers that allowed notifications (Settings) get a
Web Push (`cmd/dccd/push.go`, webpush-go): VAPID keys made on first run in `data/vapid.json`, subscriptions in state.json,
sent once per download, dropped on 404/410. `/sw.js` shows it unless a PackRate window is visible, so it reaches phones
whose tab is frozen or closed. Needs HTTPS (or localhost). Pushes go through the browser's push service (FCM on Android).

## Installable app
`manifest.webmanifest` + PNG icons (192, 512, maskable 512, 180 for iOS, 96 monochrome badge for the status bar),
rendered from favicon.svg. Chrome on Android offers Install on HTTPS.
App icon badge: the page calls `navigator.setAppBadge(running)`, each push carries `running` for the worker. Shown by
installed apps on desktop Chrome/Edge and iOS 16.4+; Android launchers only show a dot for pending notifications.

## Idle networks
Networks connect on demand: the queue's `Online` check wakes a network that isn't running.
The first time a download turns done, a network whose packs are all done (a paused or failed one keeps it connected)
is left (`sleepIfIdle`). Startup connects networks with unfinished packs. Disconnect in the UI (`Disabled`) is different: it stays off. A console command on
an idle network wakes it and asks to resend.

## Network options
HexChat parity where it matters: login method (`Login`: SASL PLAIN, server PASS, /msg NickServ, /NICKSERV; only the
chosen method's password is kept), other servers tried in turn after a failed connect, accept invalid TLS certificates,
and connect commands (HexChat syntax, slash optional), sent after login and before joins; the console only says how many
ran, since they often hold a password. An INVITE to a configured channel joins it (bots that invite on request).
Skipped: SASL EXTERNAL (client certificate), SCRAM (not in girc), Challenge Auth, second nick, real/user name, proxy.

## Reverse proxy
`DCCD_BASE_PATH=/packrate` serves the app under a path. Requests may arrive with the prefix or already stripped by the proxy
(`underBase`). index.html gets `<base href="/packrate/">` (CSP base-uri self); the page only uses URLs relative to it
(vite `base: "./"`, `url()` in api.ts), so the same build works at any path. Session cookie Path is the base.
The Origin check also accepts X-Forwarded-Host (proxies that rewrite Host); SSE sends X-Accel-Buffering: no.
