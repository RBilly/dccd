import type { Download, State } from "./api"

export function size(n: number): string {
  if (!n) return "?"
  const u = ["B", "KB", "MB", "GB", "TB"]
  let i = 0
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++ }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`
}

export function eta(d: Download, bps?: number): string {
  if (!bps || !d.Size) return ""
  const s = (d.Size - d.Received) / bps
  if (s < 60) return "under a minute left"
  if (s < 3600) return `${Math.round(s / 60)} min left`
  return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min left`
}

export const label: Record<State, string> = {
  queued: "Waiting",
  requested: "Asking bot",
  bot_queued: "Queued by bot",
  resuming: "Resuming",
  transferring: "Downloading",
  retry_wait: "Retrying",
  done: "Done",
  failed: "Failed",
  cancelled: "Paused",
  removed: "Removed",
}

export type Tab = "active" | "waiting" | "done"

export function tabOf(d: Download): Tab {
  switch (d.State) {
    case "queued":
    case "bot_queued":
    case "cancelled": // paused
      return "waiting"
    case "done":
      return "done"
    default:
      return "active" // includes failed and retrying, so problems stay in sight
  }
}

export const needsAttention = (d: Download) => d.State === "failed" || d.State === "retry_wait"

export const busy = (d: Download) => ["requested", "resuming", "transferring", "bot_queued"].includes(d.State)

/** The download a queued pack waits behind: same bot on the same network, currently busy. */
export function blocker(d: Download, all: Download[]): Download | undefined {
  if (d.State !== "queued") return
  return all.find(x => x.ID !== d.ID && busy(x) && x.Network === d.Network && x.Bot.toLowerCase() === d.Bot.toLowerCase())
}

/** Packs queued behind d's bot, in request order. */
export function nextUp(d: Download, all: Download[]): Download[] {
  return all
    .filter(x => x.State === "queued" && x.Network === d.Network && x.Bot.toLowerCase() === d.Bot.toLowerCase())
    .sort((a, b) => a.ID - b.ID)
}

export const name = (d: Download) => d.File || `Pack #${d.Pack}`

const REQ = /^\s*\/?msg\s+(\S+)\s+xdcc\s+(?:send|get)\s+#?(\d+)\s*$/i

/** Same grammar as queue.ParseRequest on the server. */
export function parseRequest(line: string): { bot: string; pack: number } | null {
  const m = REQ.exec(line)
  return m ? { bot: m[1], pack: +m[2] } : null
}

/**
 * Bot text made readable: drops the "** ... **" decoration bots use, and turns
 * DCC handshakes ("DCC SEND file 2130706433 5000 943718400") into a sentence.
 */
export function readable(text: string): string {
  let m = /^DCC SEND "?(.+?)"? \S+ \d+ (\d+)/i.exec(text)
  if (m) return `Offered ${m[1]} (${size(+m[2])})`
  m = /^DCC (RESUME|ACCEPT) "?(.+?)"? \d+ (\d+)/i.exec(text)
  if (m) return m[1].toUpperCase() === "RESUME" ? `Asked to resume at ${size(+m[3])}` : `Resume accepted at ${size(+m[3])}`
  return text.replace(/^\s*\*\*\s*/, "").replace(/\s*\*\*\s*$/, "").replace(/^\[\*\]\s*/, "")
}

export interface IrcLink { host: string; port: number; tls: boolean; channel: string; key: string }

/** Parses irc://host[:port]/[channel][?key] links (ircs:// or a "+port" means TLS). */
export function parseIrcUrl(url: string): IrcLink | null {
  const m = /^(ircs?):\/\/([^/:?#]+)(?::(\+?)(\d+))?\/?([^?]*)(?:\?(.*))?$/i.exec(url.trim())
  if (!m) return null
  const [, scheme, host, plus, port, path, key] = m
  const tls = scheme.toLowerCase() === "ircs" || !!plus
  let [channel, ...flags] = decodeURIComponent(path).split(",")
  if (flags.includes("isnick") || flags.includes("isserver")) channel = ""
  if (channel && !/^[#&+!]/.test(channel)) channel = `#${channel}`
  return { host: host.toLowerCase(), port: port ? +port : tls ? 6697 : 6667, tls, channel, key: key ? decodeURIComponent(key) : "" }
}

/** Pack numbers as people type them: "12", "#12, 15", "20-22" (ranges up to 100). Null if anything else is in there. */
export function parsePacks(s: string): number[] | null {
  const out: number[] = []
  for (const part of s.split(/[\s,]+/).filter(Boolean)) {
    const m = /^#?(\d+)(?:-#?(\d+))?$/.exec(part)
    if (!m) return null
    const a = +m[1], b = m[2] ? +m[2] : a
    if (b < a || b - a >= 100) return null
    for (let n = a; n <= b; n++) out.push(n)
  }
  return out.length ? out : null
}

/** "just now", "12 min ago", "5 h ago", "2 d ago"; older than a month: the date. */
export function ago(iso: string, now = Date.now()): string {
  const s = (now - new Date(iso).getTime()) / 1000
  if (s < 60) return "just now"
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  if (s < 30 * 86400) return `${Math.floor(s / 86400)} d ago`
  return new Date(iso).toLocaleDateString([], { dateStyle: "medium" })
}

export const tries = (n: number) => (n <= 1 ? "1st try" : `${n} tries`)
