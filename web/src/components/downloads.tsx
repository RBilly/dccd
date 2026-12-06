import { useEffect, useRef, useState } from "react"
import {
  ArrowDownToLine, CircleX, CornerDownRight, File, FileCheck2, FolderOpen, Gauge, HardDrive, HardDriveDownload,
  Clock, Hourglass, Inbox, Info, ListX, LogOut, MessageSquare, Network as NetworkIcon, Pause, Play, Plus, RotateCcw, RotateCw,
  Trash2, TriangleAlert, Users, X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, type Dccd, type Download } from "@/lib/api"
import { ago, blocker, eta, label, name, needsAttention, nextUp, readable, size, tabOf, tries, type Tab } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useDesktop } from "@/lib/use-desktop"
import { act, ScreenHeader, useConfirm } from "./common"
import { AddPacks } from "./add-packs"

export function DownloadsScreen({ s, logout }: { s: Dccd; logout: () => void }) {
  const [tab, setTab] = useState<Tab>("active")
  const [open, setOpen] = useState<number | null>(null)
  const [adding, setAdding] = useState(false)
  const desktop = useDesktop()
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null)
    addEventListener("keydown", esc)
    return () => removeEventListener("keydown", esc)
  }, [])

  const all = s.downloads
  const count = (t: Tab) => all.filter(d => tabOf(d) === t).length
  const rank = (d: Download) => (needsAttention(d) ? 0 : d.State === "transferring" ? 1 : 2)
  // Waiting runs in queue order; the rest shows newest first, problems on top.
  const shown = all.filter(d => tabOf(d) === tab).sort((a, b) => tab === "waiting" ? a.ID - b.ID : rank(a) - rank(b) || b.ID - a.ID)
  const running = all.filter(d => d.State === "transferring").length
  const total = Object.values(s.speeds).reduce((a, b) => a + b, 0)
  const history = useHistory(total)
  const detail = open == null ? undefined : all.find(d => d.ID === open)
  const hasDone = all.some(d => d.State === "done")
  const offline = new Set(s.networks.filter(n => !n.Connected && !n.Idle).map(n => n.Name))

  return (
    <div className={cn("lg:grid lg:items-start", desktop && detail && "lg:grid-cols-[minmax(0,1fr)_26rem]")}>
    <div className="min-w-0">
      <ScreenHeader title="Downloads">
        <span className={cn("mr-1 size-2 rounded-full lg:hidden", s.live ? "bg-emerald-500" : "bg-amber-500")} title={s.live ? "Live" : "Reconnecting"} />
        <Button variant="ghost" size="icon-lg" aria-label="Log out" className="lg:hidden" onClick={logout}><LogOut /></Button>
        <Button className="hidden lg:inline-flex" onClick={() => setAdding(true)}><Plus />Add packs</Button>
      </ScreenHeader>

      <div className="mx-4 mb-3 flex items-center gap-3 rounded-xl border p-3 lg:mx-6">
        <div className="relative flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground"
          title={running ? `${running} transfer${running > 1 ? "s" : ""} running` : undefined}>
          <ArrowDownToLine className="size-5" />
          {running > 0 && (
            <span aria-label={`${running} running`} className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full bg-emerald-600 text-[11px] font-semibold text-white tabular-nums ring-2 ring-background">{running}</span>
          )}
        </div>
        {running > 0 || history.some(v => v > 0) ? (
          // phone: speed above the line; desktop: line then speed, ending at the middle of the card
          <div className="min-w-0 flex-1 lg:flex lg:w-[calc(50%-3.25rem)] lg:flex-none lg:flex-row-reverse lg:items-center lg:gap-2">
            <div className="text-sm font-medium tabular-nums lg:shrink-0">{running ? `${size(total)}/s` : "Idle"}</div>
            <Sparkline values={history} className="mt-1 h-5 w-full max-w-60 lg:mt-0 lg:h-6 lg:max-w-none lg:min-w-0 lg:flex-1" />
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">Idle</div>
            <div className="text-xs text-muted-foreground">Nothing downloading</div>
          </div>
        )}
        {s.free !== undefined && (
          <span title={`Free space in ${s.downloadDir}`}
            className={cn("ml-auto flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs whitespace-nowrap tabular-nums",
              s.free < 10 * 2 ** 30 ? "border-destructive/40 text-destructive" : "text-muted-foreground")}>
            <HardDrive className="size-3.5" />{size(s.free)} free
          </span>
        )}
      </div>

      <Tabs value={tab} onValueChange={v => setTab(v as Tab)} className="mx-4 mb-1 lg:mx-6">
        <TabsList className="grid w-full grid-cols-3 lg:w-96">
          <TabsTrigger value="active">Active <Count n={count("active")} /></TabsTrigger>
          <TabsTrigger value="waiting">Waiting <Count n={count("waiting")} /></TabsTrigger>
          <TabsTrigger value="done">Done <Count n={count("done")} /></TabsTrigger>
        </TabsList>
      </Tabs>

      <ul className="px-4 lg:px-3">
        {shown.map(d => <Row key={d.ID} d={d} all={all} speed={s.speeds[d.ID]} offline={offline.has(d.Network)}
          selected={desktop && d.ID === open} onOpen={() => setOpen(d.ID)} />)}
      </ul>
      {!shown.length && (
        <div className="flex flex-col items-center gap-2 py-16 text-sm text-muted-foreground">
          <Inbox className="size-6" />
          {tab === "done" ? "Finished downloads show up here." : "Nothing here. Tap Add packs to queue some."}
        </div>
      )}
      {tab === "done" && hasDone && (
        <div className="flex justify-center py-4">
          <Button variant="outline" onClick={() => act(api("POST", "/api/downloads/clear"), "Cleared finished downloads")}>
            <ListX />Clear finished
          </Button>
        </div>
      )}

      <Button size="lg" className="fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 h-12 rounded-full px-5 shadow-lg md:right-[max(1rem,calc(50vw-21rem))] lg:hidden"
        onClick={() => setAdding(true)}>
        <Plus />Add packs
      </Button>
    </div>

      {/* desktop: detail panel beside the list while one is selected; phone: bottom sheet */}
      {desktop && detail && (
        <aside className="sticky top-0 h-dvh overflow-y-auto border-l">
          <Detail d={detail} s={s} onClose={() => setOpen(null)} />
        </aside>
      )}
      {!desktop && (
        <Drawer open={!!detail} onOpenChange={o => !o && setOpen(null)}>
          <DrawerContent>{detail && <Detail d={detail} s={s} onClose={() => setOpen(null)} inDrawer />}</DrawerContent>
        </Drawer>
      )}
      <AddPacks s={s} open={adding} onOpenChange={setAdding} />
    </div>
  )
}

const Count = ({ n }: { n: number }) => (n ? <span className="text-muted-foreground tabular-nums">{n}</span> : null)

/** The icon for states that need a glance (problems, waiting, paused); File otherwise. */
function stateIcon(d: Download): [React.ComponentType<{ className?: string }>, string] {
  return needsAttention(d) ? [TriangleAlert, "text-destructive"]
    : d.State === "done" ? [FileCheck2, "text-emerald-600"]
    : d.State === "cancelled" ? [Pause, "text-muted-foreground"]
    : d.State === "bot_queued" ? [Users, "text-amber-600"]
    : d.State === "queued" ? [Hourglass, "text-muted-foreground"]
    : [File, "text-foreground"]
}

const tile: Record<string, string> = {
  "text-destructive": "bg-destructive/10", "text-emerald-600": "bg-emerald-500/10", "text-amber-600": "bg-amber-500/10",
}

/** The poster when there is one, else the state icon in a tile. */
function RowIcon({ d, onBroken }: { d: Download; onBroken: () => void }) {
  if (d.Poster) {
    return <img src={d.Poster} alt="" loading="lazy" referrerPolicy="no-referrer" onError={onBroken}
      className="h-15 w-10 shrink-0 rounded-md bg-muted object-cover" />
  }
  const [Icon, tone] = stateIcon(d)
  return <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", tone, tile[tone] ?? "bg-muted")}><Icon className="size-5" /></div>
}

/** One plain sentence about where the download stands. */
function line(d: Download, all: Download[], speed?: number, offline = false): string {
  const b = blocker(d, all)
  switch (d.State) {
    case "transferring": return [`${size(d.Received)} of ${size(d.Size)}`, eta(d, speed)].filter(Boolean).join(", ")
    case "queued": return offline ? `Waits for ${d.Network} to connect` : b ? `Starts after ${name(b)}` : "Waiting for a free slot"
    case "requested": return "Waiting for the bot to answer"
    case "resuming": return `Resuming from ${size(d.Received)}`
    case "bot_queued": return d.Note ? d.Note.replace(/^bot queue position (\d+)$/, "Position $1 in the bot's queue") : "In the bot's queue"
    case "retry_wait": return `Retrying soon, attempt ${d.Attempts} failed`
    case "failed": return d.Note ? readable(d.Note) : "Failed"
    case "cancelled": return d.Received && d.Size ? `Paused at ${size(d.Received)} of ${size(d.Size)}` : "Paused"
    default: return label[d.State]
  }
}

function Row({ d, all, speed, offline, selected, onOpen }: { d: Download; all: Download[]; speed?: number; offline: boolean; selected: boolean; onOpen: () => void }) {
  const [broken, setBroken] = useState("")
  const shown = { ...d, Poster: d.Poster === broken ? "" : d.Poster }
  const next = d.State === "transferring" ? nextUp(d, all) : []
  const showBar = ["transferring", "resuming", "retry_wait", "failed", "cancelled"].includes(d.State) && d.Size > 0
  const [Icon, tone] = stateIcon(d)
  return (
    <li className="flex items-center gap-1 border-b last:border-0">
      <button onClick={onOpen} aria-current={selected || undefined} className={cn("flex min-w-0 flex-1 gap-3 py-3 text-left lg:rounded-lg lg:px-3 lg:hover:bg-muted/50", selected && "lg:bg-muted")}>
        <RowIcon d={shown} onBroken={() => setBroken(d.Poster)} />
        {d.State === "done" ? (
          <div className="min-w-0 flex-1 leading-5">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 truncate text-sm font-medium">{name(d)}</div>
              <span className="text-xs leading-5 font-semibold tabular-nums">{size(d.Size)}</span>
            </div>
            <div className="flex gap-3 text-xs leading-5 text-muted-foreground tabular-nums">
              {d.Speed > 0 && <span className="flex items-center gap-1"><Gauge className="size-3.5" />{size(d.Speed)}/s</span>}
              <span className="flex items-center gap-1"><RotateCcw className="size-3.5" />{tries(d.Attempts)}</span>
              {d.Finished && <span className="ml-auto" title={new Date(d.Finished).toLocaleString()}>{ago(d.Finished)}</span>}
            </div>
            <div className="truncate text-xs leading-5 text-muted-foreground/70">{d.Network} · {d.Bot}</div>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 truncate text-sm font-medium">{name(d)}</div>
              {speed ? <span className="text-xs font-medium tabular-nums">{size(speed)}/s</span> : null}
            </div>
            <div className={cn("flex items-center gap-1 text-xs", needsAttention(d) ? "text-destructive" : "text-muted-foreground")}>
              {shown.Poster && Icon !== File && <Icon className={cn("size-3.5 shrink-0", tone)} />}
              <span className="truncate">{d.Bot}, {line(d, all, speed, offline)}</span>
            </div>
            {showBar && <Progress value={(d.Received / d.Size) * 100} className={cn("mt-2 h-1.5", needsAttention(d) && "[&>*]:bg-destructive")} />}
            {next.length > 0 && (
              <div className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
                <CornerDownRight className="size-3.5" />Then {next.map(x => `#${x.Pack}`).join(", ")} from {d.Bot}
              </div>
            )}
          </div>
        )}
      </button>
      {["failed", "retry_wait", "cancelled"].includes(d.State) && (
        <Button variant="ghost" size="icon-lg" aria-label={d.State === "cancelled" ? `Resume ${name(d)}` : `Retry ${name(d)} now`} title={d.State === "cancelled" ? "Resume" : "Retry now"}
          onClick={() => act(api("POST", `/api/downloads/${d.ID}/retry`), "Asking the bot again")}>{d.State === "cancelled" ? <Play /> : <RotateCw />}</Button>
      )}
    </li>
  )
}

function Stat({ icon: Icon, label, children }: { icon: React.ComponentType<{ className?: string }>; label: string; children: React.ReactNode }) {
  return (
    <div className="rounded-lg border p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground"><Icon className="size-3.5" />{label}</div>
      <div className="mt-1 text-sm font-medium [overflow-wrap:anywhere]">{children}</div>
    </div>
  )
}

function explain(d: Download, all: Download[], maxActive: number, timeoutSec: number, offline: boolean): { tone: "info" | "problem"; text: string } | null {
  const b = blocker(d, all)
  switch (d.State) {
    case "queued":
      return { tone: "info", text: offline ? `${d.Network} is not connected. PackRate asks ${d.Bot} as soon as it is.` : b
        ? `${d.Bot} is sending you ${name(b)} and sends one file at a time. PackRate asks for this pack when it finishes.`
        : `All ${maxActive} download slots are busy. This starts when one frees up.` }
    case "bot_queued":
      return { tone: "info", text: `${d.Bot} has every slot busy and will start sending on its own when your turn comes.` }
    case "requested":
      return { tone: "info", text: `Asked ${d.Bot} for pack #${d.Pack}. If it doesn't answer within ${Math.round(timeoutSec / 60)} min, PackRate asks again.` }
    case "retry_wait":
      return { tone: "problem", text: `${readable(d.Note)}. PackRate asks again shortly and continues from where it stopped.` }
    case "cancelled":
      return { tone: "info", text: `Paused${d.Received ? ` at ${size(d.Received)}` : ""}. Resume asks ${d.Bot} again and continues from where it stopped.` }
    case "failed":
      return { tone: "problem", text: `${d.Note ? readable(d.Note).replace(/[.!]$/, "") : "The download failed"}. Retry asks the bot again and keeps what was already downloaded.` }
  }
  return d.Note ? { tone: "info", text: readable(d.Note) } : null
}

function Detail({ d, s, onClose, inDrawer = false }: { d: Download; s: Dccd; onClose: () => void; inDrawer?: boolean }) {
  // Drawer title/description need the drawer's dialog context; the desktop panel uses plain elements.
  const Title = inDrawer ? DrawerTitle : "h2"
  const Desc = inDrawer ? DrawerDescription : "p"
  const remove = useConfirm()
  const [poster, setPoster] = useState(true)
  const msgs = (s.logs[d.Network] ?? []).filter(e =>
    e.From.toLowerCase() === d.Bot.toLowerCase() || (e.From === "" && e.To.toLowerCase() === d.Bot.toLowerCase())).slice(-20)
  const why = explain(d, s.downloads, s.settings.MaxActive, s.settings.OfferTimeoutSec, s.networks.some(n => n.Name === d.Network && !n.Connected))
  const again = d.State === "cancelled" ? "Resume" : d.State === "failed" ? "Retry" : ["retry_wait", "requested"].includes(d.State) ? "Retry now" : ""
  const post = (a: string, ok: string) => act(api("POST", `/api/downloads/${d.ID}/${a}`), ok)
  const showBar = d.Size > 0 && d.State !== "done"
  // Pause keeps the partial file for Resume, so it isn't offered for bots known not to resume.
  const canPause = ["transferring", "resuming", "requested", "queued", "retry_wait"].includes(d.State) && !d.NoResume
  const pause = () => post("cancel", "Paused. Resume continues from here")
  const channel = d.Channel.split(" ")[0] // without its key

  return (
    <div className={cn("relative px-4 pb-6", inDrawer ? "overflow-y-auto" : "lg:px-6 lg:pt-4")}>
      {!inDrawer && <Button variant="ghost" size="icon-sm" className="absolute top-4 right-4" aria-label="Close details" title="Close (Esc)" onClick={onClose}><X /></Button>}
      <DrawerHeader className={cn("px-0", !inDrawer && "pr-8")}>
        <div className="flex gap-4">
          {d.Poster && poster && <img src={d.Poster} alt="" referrerPolicy="no-referrer" onError={() => setPoster(false)}
            className="aspect-[2/3] w-32 shrink-0 rounded-lg bg-muted object-cover shadow-md" />}
          <div className="flex min-w-0 flex-col items-start gap-2 text-left">
            <Title className="text-base leading-snug font-semibold [overflow-wrap:anywhere]">{name(d)}</Title>
            <Badge variant={needsAttention(d) ? "destructive" : d.State === "done" ? "secondary" : "outline"}>{label[d.State]}</Badge>
            <Desc className="text-xs leading-relaxed text-muted-foreground">
              {d.Bot}<br />pack #{d.Pack}<br />{d.Network}{channel && `, ${channel}`}
            </Desc>
          </div>
        </div>
      </DrawerHeader>

      {showBar && (
        <div className="mb-4">
          <div className="flex items-center gap-2">
            <Progress value={(d.Received / d.Size) * 100} className={cn("h-2 flex-1", needsAttention(d) && "[&>*]:bg-destructive")} />
            {canPause && (
              <Button variant="outline" size="sm" className="max-lg:size-8 max-lg:p-0" aria-label="Pause" title="Pause: Resume continues from here" onClick={pause}>
                <Pause /><span className="max-lg:hidden">Pause</span>
              </Button>
            )}
          </div>
          <div className="mt-1.5 flex justify-between text-xs text-muted-foreground tabular-nums">
            <span>{size(d.Received)} of {size(d.Size)}</span><span>{eta(d, s.speeds[d.ID])}</span>
          </div>
        </div>
      )}

      {why && (
        <div className={cn("mb-4 flex gap-2 rounded-lg border p-3 text-sm",
          why.tone === "problem" ? "border-destructive/30 bg-destructive/5 text-destructive" : "bg-muted/50")}>
          {why.tone === "problem" ? <TriangleAlert className="mt-0.5 size-4 shrink-0" /> : <Info className="mt-0.5 size-4 shrink-0" />}
          <span>{why.text}</span>
        </div>
      )}

      {d.State === "transferring" && <SpeedCard id={d.ID} now={s.speeds[d.ID]} />}

      {d.State === "done" ? (
        <div className="grid grid-cols-2 gap-2">
          <Stat icon={HardDriveDownload} label="Size">{size(d.Size)}</Stat>
          <Stat icon={Gauge} label="Average speed">{d.Speed ? `${size(d.Speed)}/s` : "Not recorded"}</Stat>
          <Stat icon={RotateCcw} label="Attempts">{tries(d.Attempts)}</Stat>
          <Stat icon={Clock} label="Finished">
            {d.Finished ? <>{ago(d.Finished)}<div className="text-xs font-normal text-muted-foreground">{new Date(d.Finished).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</div></> : "?"}
          </Stat>
          {d.Path && <div className="col-span-2"><Stat icon={FolderOpen} label="Saved as">{d.Path}</Stat></div>}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2">
          {!showBar && <Stat icon={HardDriveDownload} label="Size">{d.Size ? size(d.Size) : "Not known yet"}</Stat>}
          {d.Attempts > 0 && <Stat icon={RotateCcw} label="Attempt">{d.Attempts} of {s.settings.MaxAttempts}</Stat>}
          <Stat icon={NetworkIcon} label="Network">{d.Network}{channel && `, ${channel}`}</Stat>
        </div>
      )}
      {d.NoResume && d.State !== "done" && (
        <p className="mt-2 text-xs text-muted-foreground">{d.Bot} can't continue a stopped download, so there's no Pause: stopping means starting over.</p>
      )}

      <div className="mt-4 grid grid-cols-2 gap-2">
        {again && <Button size="lg" onClick={() => post("retry", "Asking the bot again")}>{d.State === "cancelled" ? <Play /> : <RotateCw />}{again}</Button>}
        {canPause && !showBar && <Button size="lg" variant="outline" onClick={pause}><Pause />Pause</Button>}
        {d.State === "bot_queued" && <Button size="lg" variant="outline" onClick={() => post("cancel", "Left the bot's queue")}><CircleX />Leave bot queue</Button>}
        <Button size="lg" variant={remove.armed ? "destructive" : "outline"}
          className={cn("col-span-2", !remove.armed && "text-destructive")}
          onClick={() => remove.run(() => post("remove", "Removed").then(ok => ok && onClose()))}>
          <Trash2 />{remove.armed ? (d.State === "done" ? "Tap to confirm" : "Delete partial file?") : "Remove"}
        </Button>
      </div>
      {msgs.length > 0 && (
        <>
          <h3 className="mt-6 mb-2 flex items-center gap-2 text-sm font-semibold"><MessageSquare className="size-4" />Messages with {d.Bot}</h3>
          <div className="space-y-2">
            {msgs.map((m, i) => m.From === "" ? (
              <div key={i} className="flex justify-end">
                <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground wrap-anywhere">{readable(m.Text)}</div>
              </div>
            ) : (
              <div key={i} className="flex">
                <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-muted px-3 py-2 text-sm wrap-anywhere">{readable(m.Text)}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

const HISTORY = 120 // samples, one every 5 s: the last 10 minutes

/** The last 10 minutes of a value, sampled every 5 s. Kept in the page: it starts empty after a reload. */
function useHistory(value: number): number[] {
  const latest = useRef(value)
  latest.current = value
  const [h, setH] = useState<number[]>([])
  useEffect(() => {
    const t = setInterval(() => setH(h => h.length || latest.current ? [...h, latest.current].slice(-HISTORY) : h), 5000)
    return () => clearInterval(t)
  }, [])
  return h
}

/** A bare trend line: y spans the lowest to highest sample, oldest at the left edge, newest at the right.
 *  The span is at least 10% of the top speed, so jitter of a few KB/s on a steady transfer stays a flat line. */
function Sparkline({ values, className }: { values: number[]; className?: string }) {
  const lo = Math.min(...values), hi = Math.max(...values)
  const span = Math.max(hi - lo, hi * 0.1), mid = (hi + lo) / 2
  const y = (v: number) => (span ? 10 - ((v - mid) / span) * 16 : 10) // 2 px margin so the stroke isn't clipped
  const pts = values.map((v, i) => `${(i / Math.max(values.length - 1, 1)) * 100},${y(v)}`).join(" ") // stretched to fit until 10 min are kept
  return (
    <svg viewBox="0 0 100 20" preserveAspectRatio="none" className={className} aria-hidden>
      <polyline points={pts} fill="none" className="stroke-emerald-600" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/** Speed over the last 10 minutes of a running transfer, kept by the server so it survives a reload. */
function SpeedCard({ id, now }: { id: number; now?: number }) {
  const [samples, setSamples] = useState<number[]>([])
  const [every, setEvery] = useState(5)
  useEffect(() => {
    const get = () => api<{ EverySec: number; Samples: number[] | null }>("GET", `/api/downloads/${id}/speeds`)
      .then(r => { setSamples(r.Samples ?? []); setEvery(r.EverySec) }, () => {})
    get()
    const t = setInterval(get, 5000)
    return () => clearInterval(t)
  }, [id])
  const avg = samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0
  const mins = Math.round((samples.length * every) / 60)
  return (
    <div className="mb-2 rounded-lg border p-3">
      <div className="flex items-baseline gap-2">
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><Gauge className="size-3.5" />Speed</span>
        <span className="ml-auto text-[15px] font-semibold tabular-nums">{now ? `${size(now)}/s` : "…"}</span>
        {avg > 0 && <span className="text-xs text-muted-foreground tabular-nums">avg {size(avg)}/s</span>}
      </div>
      {samples.length > 1 ? (
        <>
          <SpeedChart values={samples} avg={avg} />
          <div className="mt-1 flex justify-between text-[11px] text-muted-foreground"><span>{mins ? `${mins} min ago` : "just now"}</span><span>now</span></div>
        </>
      ) : <p className="mt-2 text-xs text-muted-foreground">The chart fills in over the first few seconds.</p>}
    </div>
  )
}

/** The details chart: speed from zero up to a round top value, with light grid lines, a filled area and the average dashed. */
function SpeedChart({ values, avg }: { values: number[]; avg: number }) {
  const peak = Math.max(...values, 1)
  const unit = peak >= 2 ** 20 ? 2 ** 20 : 2 ** 10 // round in the unit size() shows: 4 MB/s, not 3.8
  const step = 10 ** Math.floor(Math.log10(peak / unit))
  const top = Math.ceil(peak / unit / step + 0.5) * step * unit
  const W = 300, H = 80
  const x = (i: number) => (i / (values.length - 1)) * W
  const y = (v: number) => H - (v / top) * (H - 2)
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  return (
    <div className="relative mt-2">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-20 w-full" aria-hidden>
        {[0.25, 0.5, 0.75].map(f => <line key={f} x1="0" x2={W} y1={y(top * f)} y2={y(top * f)} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />)}
        <path d={`${line} L${W},${H} L0,${H}Z`} className="fill-emerald-500/15" />
        <line x1="0" x2={W} y1={y(avg)} y2={y(avg)} className="stroke-emerald-500" strokeWidth="1" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={line} fill="none" className="stroke-emerald-700" strokeWidth="2" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="absolute top-0 left-0 text-[10px] text-muted-foreground tabular-nums">{size(top)}/s</span>
    </div>
  )
}
