import { useEffect, useRef, useState } from "react"
import { Bot, Hash, SendHorizontal, Server, Terminal, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { api, type Dccd, type LogEntry } from "@/lib/api"
import { readable } from "@/lib/format"
import { cn } from "@/lib/utils"
import { useDesktop } from "@/lib/use-desktop"
import { act } from "./common"

const time = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
const isChannel = (t: string) => /^[#&+!]/.test(t)

/** Where console input goes: the server (raw commands), a channel, or a person/bot. */
type Target = { kind: "server" } | { kind: "channel" | "user"; name: string }

/** What to open: a network, optionally straight into one of its channels. */
export type ConsoleAt = { network: string; channel?: string }

/** One network's console. Phones: a sheet from the bottom, like the forms.
 *  Desktop: a large centered window, since a side panel is too narrow for chat. */
export function ConsolePanel({ s, at, onClose }: { s: Dccd; at: ConsoleAt | null; onClose: () => void }) {
  const desktop = useDesktop()
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (at && !d.open) d.showModal()
    if (!at && d.open) d.close()
  }, [at, desktop])

  if (desktop) return (
    <dialog ref={ref} onClose={onClose} onClick={e => e.target === ref.current && onClose()} aria-label="Console"
      className="m-auto h-[min(48rem,85vh)] w-[min(64rem,92vw)] overflow-hidden rounded-xl border bg-background p-0 text-foreground shadow-2xl backdrop:bg-black/40">
      {at && <ConsoleView key={at.network + (at.channel ?? "")} s={s} at={at} onClose={onClose} />}
    </dialog>
  )
  return (
    <Drawer open={!!at} onOpenChange={o => !o && onClose()}>
      <DrawerContent className="h-[90dvh] data-[vaul-drawer-direction=bottom]:max-h-[90dvh]">
        {at && <ConsoleView key={at.network + (at.channel ?? "")} s={s} at={at} onClose={onClose} inDrawer />}
      </DrawerContent>
    </Drawer>
  )
}

function ConsoleView({ s, at, onClose, inDrawer = false }: { s: Dccd; at: ConsoleAt; onClose: () => void; inDrawer?: boolean }) {
  const Title = inDrawer ? DrawerTitle : "h2"
  const Desc = inDrawer ? DrawerDescription : "p"
  const net = s.networks.find(n => n.Name === at.network)
  const [target, setTarget] = useState<Target>(at.channel ? { kind: "channel", name: at.channel } : { kind: "server" })
  const [line, setLine] = useState("")
  const list = useRef<HTMLDivElement>(null)

  const serverLog = net ? s.logs[net.Name] ?? [] : []
  // Channels we're in, plus configured ones not joined (yet).
  const channels = net ? [...new Map([...(net.Joined ?? []), ...(net.JoinFirst ?? []).map(c => c.Name), ...(net.Channels ?? []).map(c => c.Name)]
    .map(c => [c.toLowerCase(), c])).values()] : []
  // Everyone we've exchanged private messages with, plus bots we download from.
  const users = [...new Map([
    ...serverLog.flatMap(e => [e.From, e.To]).filter(n => n && n !== "*" && !isChannel(n) && n !== net?.CurrentNick),
    ...s.downloads.filter(d => d.Network === net?.Name).map(d => d.Bot),
  ].map(n => [n.toLowerCase(), n])).values()]

  const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
  const entries: LogEntry[] =
    target.kind === "server" ? serverLog
    : target.kind === "channel" ? (net ? s.logs[`${net.Name} ${target.name.toLowerCase()}`] ?? [] : [])
    : serverLog.filter(e => eq(e.From, target.name) || (e.From === "" && eq(e.To, target.name)))

  // Not scrollIntoView: that also scrolls the dialog itself, pushing the header and target list out.
  useEffect(() => { const l = list.current; if (l) l.scrollTop = l.scrollHeight }, [entries.length, net?.Name, target])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!net || !line.trim()) return
    // Commands always go as typed; plain text is a message to the selected channel or person.
    const cmd = line.startsWith("/") || target.kind === "server" ? line : `/msg ${target.name} ${line}`
    if (await act(api("POST", `/api/networks/${encodeURIComponent(net.Name)}/command`, { Line: cmd }))) setLine("")
  }

  const targets: { t: Target; label: string; icon: React.ComponentType<{ className?: string }>; dim?: boolean }[] = [
    { t: { kind: "server" }, label: net?.Name ?? "Server", icon: Server },
    ...channels.map(c => ({ t: { kind: "channel" as const, name: c }, label: c, icon: Hash, dim: !(net?.Joined ?? []).some(j => eq(j, c)) })),
    ...users.map(u => ({ t: { kind: "user" as const, name: u }, label: u, icon: Bot })),
  ]
  const same = (a: Target, b: Target) => a.kind === b.kind && (a.kind === "server" || eq(a.name, (b as { name: string }).name))
  const placeholder = target.kind === "server" ? "/msg Bot xdcc list, /join #channel" : `Message ${target.name}`

  if (!net) return null
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-3 border-b px-4 py-3 lg:px-5">
        <Terminal className="size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <Title className="font-semibold">{net.Name}</Title>
          <Desc className="text-xs text-muted-foreground">{net.Connected ? `Connected as ${net.CurrentNick}` : net.Disabled || net.Idle ? "Disconnected" : "Connecting…"}</Desc>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="Close console" title="Close (Esc)" onClick={onClose}><X /></Button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* targets: scrolling chips on phones, a list on desktop */}
        <nav aria-label="Send to" className="flex shrink-0 gap-1.5 overflow-x-auto px-4 py-3 [scrollbar-width:none] lg:w-56 lg:flex-col lg:overflow-y-auto lg:border-r lg:px-3">
          {targets.map(({ t, label, icon: Icon, dim }) => {
            const on = same(t, target)
            return (
              <button key={`${t.kind}:${label}`} onClick={() => setTarget(t)} aria-pressed={on} title={dim ? "Not joined" : undefined}
                className={cn("flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm lg:rounded-md lg:border-0 lg:px-2.5 lg:py-1.5",
                  on ? "border-primary bg-primary text-primary-foreground lg:bg-muted lg:font-medium lg:text-foreground"
                     : "text-muted-foreground hover:text-foreground lg:hover:bg-muted/50",
                  dim && !on && "opacity-60")}>
                <Icon className="size-3.5 shrink-0" /><span className="truncate">{t.kind === "server" ? "Server" : label.replace(/^#/, "")}</span>
              </button>
            )
          })}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={list} className="flex-1 space-y-2 overflow-y-auto px-4 pb-4 text-sm lg:px-5 lg:pt-4">
            {!entries.length && (
              <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
                <Terminal className="size-6" />
                {target.kind === "server" ? "Server notices and private messages show up here."
                  : target.kind === "channel" ? `Nothing said in ${target.name} since PackRate started.`
                  : `No messages with ${target.name} yet.`}
              </div>
            )}
            {entries.map((e, i) => (
              <div key={i} className="flex gap-3">
                <span className="w-10 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{time(e.Time)}</span>
                <div className="min-w-0 flex-1 wrap-anywhere">
                  {e.From === "*" ? (
                    <span className="text-muted-foreground">{readable(e.Text)}</span>
                  ) : e.From === "" ? (
                    target.kind === "server" && e.To
                      ? <><span className="font-medium">{net.CurrentNick || "you"}</span> <span className="text-muted-foreground">to {e.To}:</span> {readable(e.Text)}</>
                      : e.To ? <><span className="font-medium">{net.CurrentNick || "you"}</span> {readable(e.Text)}</>
                      : <span className="font-mono text-[13px] text-muted-foreground">{e.Text}</span>
                  ) : (
                    <><span className="font-medium">{e.From}</span> <span className="text-foreground/80">{readable(e.Text)}</span></>
                  )}
                </div>
              </div>
            ))}
          </div>

          <form onSubmit={send} className="flex gap-2 border-t bg-background p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] lg:px-5">
            <Input value={line} onChange={e => setLine(e.target.value)} placeholder={placeholder} autoFocus={!inDrawer}
              autoCapitalize="off" autoComplete="off" aria-label={target.kind === "server" ? "Command" : `Message ${target.name}`} />
            <Button size="icon-lg" aria-label="Send" disabled={!line.trim()}><SendHorizontal /></Button>
          </form>
        </div>
      </div>
    </div>
  )
}
