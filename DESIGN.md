# dccd — headless DCC/XDCC download manager

Go single binary in Docker on a NAS; web UI (html/template + htmx + SSE) for remote control.
Single user, password (bcrypt hash in `DCCD_PASSWORD_HASH`). SQLite (`modernc.org/sqlite`, no cgo).
IRC via `github.com/lrstanley/girc`.

## Scope v1
- Networks: autoconnect, reconnect w/ backoff, SASL/NickServ, autojoin channels.
- `irc://host[:port]/channel` links: web UI calls `navigator.registerProtocolHandler("irc", "/open?url=%s")`
  (needs HTTPS). Unknown network → prefilled "add network" form.
- XDCC requests (`xdcc send #N`), bot queue tracking, `xdcc remove` on cancel.
- Resume (DCC RESUME/ACCEPT) + auto-retry with exponential backoff, stall timeout.
- Out of v1: passive DCC, post-processing, packlist search, multi-user.

## Security rules
- Auto-accept only offers matching a pending request (network + bot nick). Others → approval list.
- Filenames via `dcc.SafeName`; writes confined to download dir; `.part` then rename, never overwrite.
- Reject transfers exceeding announced size / free disk.

## Download states
queued → requested → (bot_queued) → offered → (resuming) → transferring → done
failures → retry_wait → requested | failed; cancelled from queued/transferring.
One active request per bot; global parallel limit.

## Layout
- `dcc/` DCC parse/transfer/resume (done, tested)
- `irc/` network manager (done, tested) · `queue/` scheduler + XDCC flow (done, tested) · `store.go` sqlite · `web.go` HTTP/SSE/auth
- `cmd/dccd/main.go`, `web/*.html`, Dockerfile, compose.yml

## Build order
1. ~~DCC core~~ 2. ~~IRC network manager~~ 3. ~~queue + XDCC flow~~ 4. web UI 5. irc:// handler, auth, TLS, Docker
