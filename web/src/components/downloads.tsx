import { useEffect, useState } from "react"
import {
  ArrowDownToLine, CircleX, CornerDownRight, File, FileCheck2, FolderOpen, Gauge, HardDriveDownload,
  Hourglass, Inbox, Info, ListX, LogOut, MessageSquare, Network as NetworkIcon, Plus, RotateCcw, RotateCw,
  Trash2, TriangleAlert, Users, X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Progress } from "@/components/ui/progress"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { api, type Dccd, type Download } from "@/lib/api"
import { blocker, eta, label, name, needsAttention, nextUp, readable, size, tabOf, type Tab } from "@/lib/format"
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
  const detail = open == null ? undefined : all.find(d => d.ID === open)
  const hasDone = all.some(d => d.State === "done")
  const offline = new Set(s.networks.filter(n => !n.Connected).map(n => n.Name))

  return (
    <div className={cn("lg:grid lg:items-start", desktop && detail && "lg:grid-cols-[minmax(0,1fr)_26rem]")}>
    <div className="min-w-0">
      <ScreenHeader title="Downloads">
        <span className={cn("mr-1 size-2 rounded-full lg:hidden", s.live ? "bg-emerald-500" : "bg-amber-500")} title={s.live ? "Live" : "Reconnecting"} />
        <Button variant="ghost" size="icon-lg" aria-label="Log out" className="lg:hidden" onClick={logout}><LogOut /></Button>
        <Button className="hidden lg:inline-flex" onClick={() => setAdding(true)}><Plus />Add packs</Button>
      </ScreenHeader>

      <div className="mx-4 mb-3 flex items-center gap-3 rounded-xl border p-3 lg:mx-6">
        <div className="flex size-10 items-center justify-center rounded-lg bg-primary text-primary-foreground"><ArrowDownToLine className="size-5" /></div>
        <div>
          <div className="text-sm font-medium tabular-nums">{running ? `${size(total)}/s` : "Idle"}</div>
          <div className="text-xs text-muted-foreground">
            {running ? `${running} transfer${running > 1 ? "s" : ""} running` : "Nothing downloading right now"}
          </div>
        </div>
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

      <Button size="lg" className="fixed right-4 bottom-20 z-30 h-12 rounded-full px-5 shadow-lg md:right-[max(1rem,calc(50vw-21rem))] lg:hidden"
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

/** The poster when there is one (with a small state badge), else a state icon. */
function RowIcon({ d }: { d: Download }) {
  const [broken, setBroken] = useState("")
  const [Icon, tone] =
    needsAttention(d) ? [TriangleAlert, "bg-destructive/10 text-destructive"]
    : d.State === "done" ? [FileCheck2, "bg-emerald-500/10 text-emerald-600"]
    : d.State === "cancelled" ? [CircleX, "bg-muted text-muted-foreground"]
    : d.State === "bot_queued" ? [Users, "bg-amber-500/10 text-amber-600"]
    : d.State === "queued" ? [Hourglass, "bg-muted text-muted-foreground"]
    : [File, "bg-muted text-foreground"]
  if (d.Poster && broken !== d.Poster) {
    return (
      <div className="relative h-15 w-10 shrink-0">
        <img src={d.Poster} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(d.Poster)}
          className="size-full rounded-md bg-muted object-cover" />
        {Icon !== File && (
          <span className={cn("absolute -right-1.5 -bottom-1.5 flex size-5 items-center justify-center rounded-full ring-2 ring-background bg-background", tone)}>
            <Icon className="size-3" />
          </span>
        )}
      </div>
    )
  }
  return <div className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", tone)}><Icon className="size-5" /></div>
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
    case "done": return `${size(d.Size)}${d.Finished ? `, finished ${new Date(d.Finished).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}` : ""}`
    default: return label[d.State]
  }
}

function Row({ d, all, speed, offline, selected, onOpen }: { d: Download; all: Download[]; speed?: number; offline: boolean; selected: boolean; onOpen: () => void }) {
  const next = d.State === "transferring" ? nextUp(d, all) : []
  const showBar = ["transferring", "resuming", "retry_wait", "failed"].includes(d.State) && d.Size > 0
  return (
    <li className="border-b last:border-0">
      <button onClick={onOpen} aria-current={selected || undefined} className={cn("flex w-full gap-3 py-3 text-left lg:rounded-lg lg:px-3 lg:hover:bg-muted/50", selected && "lg:bg-muted")}>
        <RowIcon d={d} />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <div className="min-w-0 flex-1 truncate text-sm font-medium">{name(d)}</div>
            {speed ? <span className="text-xs font-medium tabular-nums">{size(speed)}/s</span> : null}
          </div>
          <div className={cn("truncate text-xs", needsAttention(d) ? "text-destructive" : "text-muted-foreground")}>
            {d.Bot}, {line(d, all, speed, offline)}
          </div>
          {showBar && <Progress value={(d.Received / d.Size) * 100} className={cn("mt-2 h-1.5", needsAttention(d) && "[&>*]:bg-destructive")} />}
          {next.length > 0 && (
            <div className="mt-1.5 flex items-center gap-1 text-xs text-muted-foreground">
              <CornerDownRight className="size-3.5" />Then {next.map(x => `#${x.Pack}`).join(", ")} from {d.Bot}
            </div>
          )}
        </div>
      </button>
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
  const msgs = (s.logs[d.Network] ?? []).filter(e =>
    e.From.toLowerCase() === d.Bot.toLowerCase() || (e.From === "" && e.To.toLowerCase() === d.Bot.toLowerCase())).slice(-20)
  const why = explain(d, s.downloads, s.settings.MaxActive, s.settings.OfferTimeoutSec, s.networks.some(n => n.Name === d.Network && !n.Connected))
  const canCancel = !["done", "failed", "cancelled"].includes(d.State)
  const canRetry = d.State === "failed" || d.State === "cancelled"
  const post = (a: string, ok: string) => act(api("POST", `/api/downloads/${d.ID}/${a}`), ok)

  return (
    <div className={cn("px-4 pb-6", inDrawer ? "overflow-y-auto" : "lg:px-6 lg:pt-4")}>
      <DrawerHeader className="px-0">
        <div className="flex items-start gap-3">
          {d.Poster && <img src={d.Poster} alt="" referrerPolicy="no-referrer" className="w-16 shrink-0 rounded-md bg-muted object-cover"
            onError={e => { e.currentTarget.hidden = true }} />}
          <div className="min-w-0 flex-1">
            <Title className="font-semibold leading-snug break-all">{name(d)}</Title>
            <Desc className="text-sm text-muted-foreground">{d.Bot}, pack #{d.Pack}, {d.Network}</Desc>
          </div>
          <Badge variant={needsAttention(d) ? "destructive" : d.State === "done" ? "secondary" : "outline"}>{label[d.State]}</Badge>
          {!inDrawer && <Button variant="ghost" size="icon-sm" className="-mt-1 -mr-2" aria-label="Close details" title="Close (Esc)" onClick={onClose}><X /></Button>}
        </div>
      </DrawerHeader>

      {d.Size > 0 && d.State !== "done" && <Progress value={(d.Received / d.Size) * 100} className="mb-4 h-2" />}

      {why && (
        <div className={cn("mb-4 flex gap-2 rounded-lg border p-3 text-sm",
          why.tone === "problem" ? "border-destructive/30 bg-destructive/5 text-destructive" : "bg-muted/50")}>
          {why.tone === "problem" ? <TriangleAlert className="mt-0.5 size-4 shrink-0" /> : <Info className="mt-0.5 size-4 shrink-0" />}
          <span>{why.text}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        {s.speeds[d.ID] ? <Stat icon={Gauge} label="Speed">{size(s.speeds[d.ID])}/s</Stat> : null}
        <Stat icon={HardDriveDownload} label="Progress">{d.Size ? `${size(d.Received)} of ${size(d.Size)}` : "Size not known yet"}</Stat>
        {d.Attempts > 0 && <Stat icon={RotateCcw} label="Attempt">{d.Attempts} of {s.settings.MaxAttempts}</Stat>}
        <Stat icon={NetworkIcon} label="Network">{d.Network}{d.Channel && `, ${d.Channel}`}</Stat>
        {d.Path && <Stat icon={FolderOpen} label="Saved as">{d.Path}</Stat>}
      </div>

      <div className="mt-4 grid grid-cols-2 gap-2">
        {canRetry && <Button size="lg" onClick={() => post("retry", "Asking the bot again")}><RotateCw />Retry</Button>}
        {canCancel && (
          <Button size="lg" variant="outline" onClick={() => post("cancel", "Cancelled")}>
            <CircleX />{d.State === "bot_queued" ? "Leave bot queue" : "Cancel"}
          </Button>
        )}
        <Button size="lg" variant={remove.armed ? "destructive" : "outline"}
          className={cn(!remove.armed && "text-destructive")}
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
                <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-primary px-3 py-2 text-sm text-primary-foreground break-words">{readable(m.Text)}</div>
              </div>
            ) : (
              <div key={i} className="flex">
                <div className="max-w-[85%] rounded-2xl rounded-bl-sm bg-muted px-3 py-2 text-sm break-words">{readable(m.Text)}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
