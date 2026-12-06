import { useCallback, useEffect, useRef, useState } from "react"
import { notifyDone } from "./notify"

export type State =
  | "queued" | "requested" | "bot_queued" | "resuming" | "transferring"
  | "retry_wait" | "done" | "failed" | "cancelled" | "removed"

export interface Download {
  ID: number
  Network: string
  Bot: string
  Channel: string
  Pack: number
  State: State
  File: string
  Size: number
  Received: number
  Attempts: number
  Note: string
  Path: string
  Poster: string // image URL, "" until one is found
  Speed: number // average bytes/s, once done
  NoResume: boolean // the bot ignored a resume request: no Pause for its packs
  Created: string
  Finished: string
}

export interface Channel { Name: string; Key: string }

export interface Network {
  Name: string
  Host: string
  Port: number
  TLS: boolean
  TLSInsecure: boolean // accept any certificate
  Servers: string[] | null // other "host:port", tried in turn when one fails
  Nick: string
  Login: "" | "sasl" | "pass" | "nickserv" | "nickserv-cmd"
  SASLUser: string
  SASLPass: string
  ServerPass: string
  NickServPass: string
  Commands: string[] | null // sent on every connect, before joining: "msg bot invite me"
  JoinFirst: Channel[] | null // required by the network before any bot sends
  Channels: Channel[] | null // where bots listen
  Disabled: boolean
  Connected: boolean
  Idle: boolean // enabled, but left while nothing downloads; reconnects for the next pack
  CurrentNick: string
  Joined: string[] | null
  HasSASLPass: boolean // saved passwords never come back from the server, only whether one is set
  HasNickServPass: boolean
  HasServerPass: boolean
}

/** From is "" for what we sent, "*" for server notices, else the sender's nick.
 *  Logs are keyed "network" (server + private) or "network #channel". */
export interface LogEntry { Time: string; From: string; To: string; Text: string }

export interface Settings {
  MaxActive: number; MaxAttempts: number; OfferTimeoutSec: number; StallSec: number; RetryBaseSec: number
}

export class Unauthorized extends Error {}

/** "/api/x" -> "api/x": resolved against the page's <base>, so the app works under a reverse-proxy sub path (/packrate/). */
export const url = (path: string) => new URL(path.replace(/^\//, ""), document.baseURI).href

export async function api<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(url(path), {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (r.status === 401 && path !== "/login") throw new Unauthorized()
  if (!r.ok) throw new Error((await r.text()).trim() || r.statusText)
  return (r.headers.get("Content-Type") ?? "").includes("json") ? r.json() : (undefined as T)
}

const LOG_LINES = 300

/** Full app state, kept live over SSE. speeds are bytes/s estimated from progress events. */
export function useDccd() {
  const [downloads, setDownloads] = useState<Map<number, Download>>(new Map())
  const [networks, setNetworks] = useState<Network[]>([])
  const [logs, setLogs] = useState<Record<string, LogEntry[]>>({})
  const [settings, setSettings] = useState<Settings>({ MaxActive: 3, MaxAttempts: 5, OfferTimeoutSec: 120, StallSec: 120, RetryBaseSec: 30 })
  const [downloadDir, setDownloadDir] = useState("")
  const [version, setVersion] = useState("")
  const [speeds, setSpeeds] = useState<Record<number, number>>({})
  const [free, setFree] = useState<number>() // bytes free in the download folder
  const [authed, setAuthed] = useState<boolean | null>(null)
  const [live, setLive] = useState(false)
  const last = useRef<Record<number, { t: number; r: number }>>({})
  const finished = useRef(new Set<number>()) // done downloads already notified or loaded as done

  const load = useCallback(async () => {
    try {
      const s = await api<{ Downloads: Download[]; Networks: Network[]; Logs: Record<string, LogEntry[]>; Settings: Settings; DownloadDir: string; Version: string }>("GET", "/api/state")
      for (const d of s.Downloads) if (d.State === "done") finished.current.add(d.ID)
      setDownloads(new Map(s.Downloads.map(d => [d.ID, d])))
      setNetworks(s.Networks)
      setLogs(s.Logs ?? {})
      setSettings(s.Settings)
      setDownloadDir(s.DownloadDir)
      setVersion(s.Version)
      setAuthed(true)
    } catch (e) {
      if (e instanceof Unauthorized) setAuthed(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  useSessionRefresh(authed, setAuthed)

  useEffect(() => {
    if (!authed) return
    const get = () => api<{ Free: number }>("GET", "/api/disk").then(r => setFree(r.Free), () => setFree(undefined))
    get()
    const t = setInterval(get, 15_000)
    return () => clearInterval(t)
  }, [authed])

  const [stream, setStream] = useState(0) // bumped to open a new event stream
  useEffect(() => {
    if (!authed) return
    const es = new EventSource(url("/api/events"))
    es.onopen = () => { setLive(true); load() } // full reload covers anything missed while disconnected
    es.onerror = () => {
      setLive(false)
      // The server ends the stream when the session does; the browser's reconnect then gets a 401
      // and gives up. load() turns that 401 into the login screen; otherwise try again shortly.
      if (es.readyState === EventSource.CLOSED) load().then(() => setTimeout(() => setStream(n => n + 1), 3000))
    }
    es.onmessage = ev => {
      const { kind, data } = JSON.parse(ev.data)
      if (kind === "download") {
        const d = data as Download
        trackSpeed(d)
        if (d.State === "done" && !finished.current.has(d.ID)) {
          finished.current.add(d.ID)
          notifyDone(d)
        }
        setDownloads(prev => {
          const next = new Map(prev)
          if (d.State === "removed") next.delete(d.ID)
          else next.set(d.ID, d)
          return next
        })
      } else if (kind === "log") {
        const { Key: net, Entry } = data as { Key: string; Entry: LogEntry }
        setLogs(prev => ({ ...prev, [net]: [...(prev[net] ?? []), Entry].slice(-LOG_LINES) }))
      } else if (kind === "network" || kind === "settings") {
        load()
      }
    }
    return () => es.close()
  }, [authed, load, stream])

  function trackSpeed(d: Download) {
    const now = Date.now(), p = last.current[d.ID]
    if (d.State !== "transferring") {
      delete last.current[d.ID]
      setSpeeds(s => { const { [d.ID]: _, ...rest } = s; return rest })
      return
    }
    last.current[d.ID] = { t: now, r: d.Received }
    if (p && now > p.t && d.Received >= p.r) {
      const inst = (d.Received - p.r) * 1000 / (now - p.t)
      setSpeeds(s => ({ ...s, [d.ID]: s[d.ID] ? 0.7 * s[d.ID] + 0.3 * inst : inst }))
    }
  }

  return { downloads: [...downloads.values()], networks, logs, settings, downloadDir, version, speeds, free, authed, setAuthed, live, reload: load }
}

export type Dccd = ReturnType<typeof useDccd>

const REFRESH_EVERY = 10 * 60_000 // well inside the server's 1 h session

/** Keeps the session alive while someone is using the page: after a tap, click, key or scroll,
 *  the session is renewed (at most every 10 min). An hour without any of those and the server
 *  ends it. Downloads don't care: they run on the server whether anyone is logged in or not. */
function useSessionRefresh(authed: boolean | null, setAuthed: (a: boolean) => void) {
  useEffect(() => {
    if (!authed) return
    let last = 0 // 0: the first activity renews right away (the session may already be old)
    const busy = () => {
      if (Date.now() - last < REFRESH_EVERY) return
      last = Date.now()
      api("POST", "/api/session/refresh").catch(e => { if (e instanceof Unauthorized) setAuthed(false) })
    }
    const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const
    events.forEach(e => addEventListener(e, busy, { passive: true }))
    return () => events.forEach(e => removeEventListener(e, busy))
  }, [authed, setAuthed])
}

/** A pack found on an indexer (xdcc.eu). Host is the IRC server; Bytes approximates Size. */
export interface SearchResult {
  Network: string; Host: string; Channel: string; Bot: string; Pack: number; Gets: number; Size: string; Bytes: number; Name: string
}
