import { useEffect, useRef, useState } from "react"
import { Bot, Hash, SendHorizontal, Server, Terminal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, type Dccd, type LogEntry } from "@/lib/api"
import { readable } from "@/lib/format"
import { cn } from "@/lib/utils"
import { act, ScreenHeader } from "./common"

const time = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })
const isChannel = (t: string) => /^[#&+!]/.test(t)

/** Where console input goes: the server (raw commands), a channel, or a person/bot. */
type Target = { kind: "server" } | { kind: "channel" | "user"; name: string }

export function ConsoleScreen({ s, network, setNetwork }: { s: Dccd; network?: string; setNetwork: (n: string) => void }) {
  const net = s.networks.find(n => n.Name === network) ?? s.networks[0]
  const [target, setTarget] = useState<Target>({ kind: "server" })
  const [line, setLine] = useState("")
  const end = useRef<HTMLDivElement>(null)

  const serverLog = net ? s.logs[net.Name] ?? [] : []
  // Channels we're in, plus configured ones not joined (yet).
  const channels = net ? [...new Map([...(net.Joined ?? []), ...(net.Channels ?? []).map(c => c.Name)]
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

  useEffect(() => { setTarget({ kind: "server" }) }, [net?.Name])
  useEffect(() => { end.current?.scrollIntoView({ block: "end" }) }, [entries.length, net?.Name, target])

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

  return (
    <div className="flex min-h-[calc(100dvh-5rem)] flex-col lg:h-dvh lg:min-h-0">
      <ScreenHeader title="Console">
        {s.networks.length > 0 && (
          <Select value={net?.Name} onValueChange={setNetwork}>
            <SelectTrigger size="sm" aria-label="Network"><SelectValue /></SelectTrigger>
            <SelectContent>{s.networks.map(n => <SelectItem key={n.Name} value={n.Name}>{n.Name}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </ScreenHeader>

      {net && (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row lg:border-t">
          {/* targets: scrolling chips on phones, a list on desktop */}
          <nav aria-label="Send to" className="sticky top-[calc(max(env(safe-area-inset-top),0.75rem)+2.75rem)] z-20 flex gap-1.5 overflow-x-auto bg-background/95 px-4 pb-3 backdrop-blur [scrollbar-width:none] lg:static lg:bg-transparent lg:backdrop-blur-none lg:w-56 lg:shrink-0 lg:flex-col lg:overflow-y-auto lg:border-r lg:px-3 lg:py-3">
            {targets.map(({ t, label, icon: Icon, dim }) => {
              const on = same(t, target)
              return (
                <button key={`${t.kind}:${label}`} onClick={() => setTarget(t)} aria-pressed={on} title={dim ? "Not joined" : undefined}
                  className={cn("flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm lg:rounded-md lg:border-0 lg:px-2.5 lg:py-1.5",
                    on ? "border-primary bg-primary text-primary-foreground lg:bg-muted lg:font-medium lg:text-foreground"
                       : "text-muted-foreground hover:text-foreground lg:hover:bg-muted/50",
                    dim && !on && "opacity-60")}>
                  <Icon className="size-3.5 shrink-0" /><span className="truncate">{label.replace(/^#/, "")}</span>
                </button>
              )
            })}
          </nav>

          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex-1 space-y-2 overflow-y-auto px-4 pb-4 text-sm lg:px-6 lg:pt-4">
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
                  <div className="min-w-0 flex-1 break-words">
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
              <div ref={end} />
            </div>

            <form onSubmit={send} className="sticky bottom-16 flex gap-2 border-t bg-background p-3 lg:bottom-0 lg:px-6">
              <Input value={line} onChange={e => setLine(e.target.value)} placeholder={placeholder}
                autoCapitalize="off" autoComplete="off" aria-label={target.kind === "server" ? "Command" : `Message ${target.name}`} />
              <Button size="icon-lg" aria-label="Send" disabled={!line.trim()}><SendHorizontal /></Button>
            </form>
          </div>
        </div>
      )}
      {!net && (
        <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
          <Terminal className="size-6" />Add a network to use the console.
        </div>
      )}
    </div>
  )
}
