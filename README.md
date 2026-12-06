# PackRate

A download manager for XDCC bots on IRC that runs on your NAS or server and works from any browser, phone included.
It stays connected to your IRC networks and downloads packs in the background, so you don't need an IRC client open.

- Search packs across networks (via xdcc.eu) and get them in one tap
- Queue packs by bot and pack number, or paste `/msg Bot xdcc send #12` lines
- Waits its turn when a bot's slots are full, retries on failure, resumes partial files
- Connects to a network only while it has unfinished packs, and leaves once they are all done
- Shows a poster for movies and series while they download
- Notifies you when a download finishes, also with the page closed (on HTTPS)
- Installs as an app on Android, iPhone and desktop (on HTTPS), with running downloads on the app icon where supported
- One small Docker image (about 13 MB), one password

The project is called `dccd` in code, the Docker image and settings; PackRate is the name you see in the app.

## Run with Docker Compose

You need Docker with the Compose plugin (Synology Container Manager, Unraid, TrueNAS and Portainer all work).

1. Make a folder for PackRate and put [`compose.yml`](compose.yml) in it.
2. Next to it, create a file named `.env` with a (long) random password:

   ```sh
   echo "DCCD_PASSWORD=$(openssl rand -base64 12)" > .env
   ```

   To keep downloads somewhere other than `./downloads`, add a line such as `DOWNLOADS=/volume1/media/xdcc`.
3. Create the two folders PackRate writes to, and find out which user owns them:

   ```sh
   mkdir -p data downloads
   id    # prints uid=1000(you) gid=100(users) ...
   ```

   Put those numbers in the `user:` line of `compose.yml` (for example `user: "1000:100"`).
   PackRate runs as that user, so the files it downloads belong to you.
4. Start it:

   ```sh
   docker compose up -d
   ```

5. Open `http://<your-nas>:8080` and log in with the password from `.env`.

Then add a network on the Networks screen, and search or add packs.

### On your phone

Open PackRate in Chrome and choose **Install app** (or **Add to Home screen**) from the menu: it then opens like an app,
without the browser bars. In Settings, turn on notifications to hear about finished downloads even when PackRate is closed.
Both need HTTPS (see below).

### Clicking irc:// links on other sites

In Settings, choose **Open irc:// links in PackRate** once per browser. Then a channel link clicked on a site like xdcc.eu
opens PackRate: it joins that channel (adding the network first if it's new) and opens Add packs, where you paste the
`/msg Bot xdcc send #12` line from the same site. Browsers only allow this on HTTPS (see below), and only desktop
Chrome, Edge and Firefox support it; on a phone, paste the link in Settings instead.

### Getting the image

Images are published to GitHub Container Registry by the [image workflow](.github/workflows/image.yml)
for `linux/amd64` and `linux/arm64`:

| Tag | What |
|---|---|
| `ghcr.io/rbilly/dccd:latest` | Latest build of `main` |
| `ghcr.io/rbilly/dccd:1.2.3` | A release (`v1.2.3` git tag) |
| `ghcr.io/rbilly/dccd:<branch>` | Latest build of a branch |

### Updating

```sh
docker compose pull && docker compose up -d
```

Downloads in progress continue from where they stopped after the restart. You'll need to log in again.

### Without Compose

```sh
docker run -d --name dccd --restart unless-stopped \
  -p 8080:8080 -e DCCD_PASSWORD='...' \
  --user 1000:1000 --read-only --cap-drop ALL --security-opt no-new-privileges:true \
  -v "$PWD/data:/data" -v "$PWD/downloads:/downloads" \
  ghcr.io/rbilly/dccd:latest
```

### Podman

The image is a standard OCI image, so Podman runs it as is (`podman compose up -d`, or `podman-compose`).
Rootless Podman maps container users to other ids on the host, so downloads would not belong to you. Run as yourself instead:

```sh
podman run -d --name dccd --restart unless-stopped \
  -p 8080:8080 -e DCCD_PASSWORD='...' \
  --userns=keep-id --user "$(id -u):$(id -g)" --read-only --cap-drop ALL --security-opt no-new-privileges \
  -v "$PWD/data:/data:Z" -v "$PWD/downloads:/downloads:Z" \
  ghcr.io/rbilly/dccd:latest
```

With Compose, add `userns_mode: keep-id` under the service. `:Z` relabels the folders for SELinux
(Fedora, RHEL); leave it out elsewhere.

## Versions

Releases are git tags (`v0.1.0`); each publishes `ghcr.io/rbilly/dccd:0.1.0` and `:0.1`. `latest` follows the `main` branch.
The running version shows at the bottom of Settings and in the log at startup.

## Settings

Set with environment variables (in `compose.yml` or `.env`). Everything else, such as how many downloads run at once,
is in the app under Settings.

| Variable | Default (Docker) | What |
|---|---|---|
| `DCCD_PASSWORD` | required | Password for the web page |
| `DCCD_ADDR` | `:8080` | Address and port to listen on |
| `DCCD_DATA` | `/data` | Folder for `state.json` (networks, queue, settings) |
| `DCCD_DOWNLOADS` | `/downloads` | Where files are saved; in Docker, mount your folder there instead |
| `DCCD_TLS_CERT`, `DCCD_TLS_KEY` | unset | PEM certificate and key files: serve HTTPS directly |
| `DCCD_BASE_PATH` | unset | Path the app is published under by a reverse proxy, e.g. `/packrate` |

PackRate only makes outgoing connections (to IRC servers, the bots sending files, xdcc.eu and IMDb for search and posters, and
your browsers' push services for notifications), so the web port is the only one to publish.

## HTTPS and access from outside

Over plain `http://` the password and login cookie travel unencrypted, and browsers turn off notifications, installing as an app
and `irc://` link handling. On your home network that's usually acceptable; otherwise:

- **From outside your home:** use a VPN such as Tailscale or WireGuard rather than forwarding the port on your router.
- **HTTPS:** put PackRate behind your NAS's reverse proxy with a Let's Encrypt certificate (the proxy must send
  `X-Forwarded-Proto: https`), or set `DCCD_TLS_CERT` and `DCCD_TLS_KEY`.

What's built in: a login lasts one hour and is renewed while you use the page; after 3 wrong passwords an address waits,
doubling up to 15 minutes; saved IRC passwords are never sent back to the browser. Downloads continue whether or not
anyone is logged in.

### Behind a reverse proxy

At its own domain (`https://packrate.mydomain`) nothing needs setting. Under a path such as `https://mydomain/packrate`,
set `DCCD_BASE_PATH=/packrate`. The proxy may pass the path on as is or strip `/packrate`; both work. nginx example:

```nginx
location /packrate/ {
    proxy_pass http://dccd:8080;                   # or http://dccd:8080/ to strip the prefix
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 1h;                         # live updates use one long request
}
```

The proxy must send `X-Forwarded-Proto: https` when it serves HTTPS, and either keep the `Host` header or send
`X-Forwarded-Host`; otherwise changes from the page are refused as cross-site. Behind a proxy every visitor shares the
proxy's address, so wrong passwords from anyone make everyone wait.

## Build from source

With Docker, for the machine you're on or for another one:

```sh
docker build -t ghcr.io/rbilly/dccd:latest .
docker buildx build --platform linux/arm64 -t dccd:arm64 .   # e.g. for an ARM NAS, no emulation needed
```

Without Docker you need Go 1.27 and Node.js 24:

```sh
cd web && npm ci && npm run build && cd ..   # builds the web page into cmd/dccd/ui/dist
go build ./cmd/dccd                          # one binary with the page embedded
DCCD_PASSWORD=secret ./dccd                  # data in ./data, files in ./downloads
```

### Development

```sh
go test ./...                     # server
cd web && npm run dev             # page with live reload; proxies the API to a dccd running on :8080
cd web && npm run check           # parser checks
```

[DESIGN.md](DESIGN.md) describes how it works inside.
