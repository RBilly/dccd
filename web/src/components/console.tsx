import { useEffect, useRef, useState } from "react"
import { SendHorizontal, Terminal } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, type Dccd } from "@/lib/api"
import { readable } from "@/lib/format"
import { act, ScreenHeader } from "./common"

const time = (t: string) => new Date(t).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false })

export function ConsoleScreen({ s, network, setNetwork }: { s: Dccd; network?: string; setNetwork: (n: string) => void }) {
  const net = network && s.networks.some(n => n.Name === network) ? network : s.networks[0]?.Name
  const entries = net ? s.logs[net] ?? [] : []
  const [line, setLine] = useState("")
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }) }, [entries.length, net])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!net || !line.trim()) return
    if (await act(api("POST", `/api/networks/${encodeURIComponent(net)}/command`, { Line: line }))) setLine("")
  }

  return (
    <div className="flex min-h-[calc(100dvh-5rem)] flex-col">
      <ScreenHeader title="Console">
        {s.networks.length > 0 && (
          <Select value={net} onValueChange={setNetwork}>
            <SelectTrigger size="sm" aria-label="Network"><SelectValue /></SelectTrigger>
            <SelectContent>{s.networks.map(n => <SelectItem key={n.Name} value={n.Name}>{n.Name}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </ScreenHeader>

      <div className="flex-1 space-y-2 px-4 pb-4 text-sm">
        {!entries.length && (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-muted-foreground">
            <Terminal className="size-6" />
            {net ? "Bot replies and server notices show up here." : "Add a network to use the console."}
          </div>
        )}
        {entries.map((e, i) => (
          <div key={i} className="flex gap-3">
            <span className="w-10 shrink-0 pt-0.5 text-xs text-muted-foreground tabular-nums">{time(e.Time)}</span>
            <div className="min-w-0 flex-1 break-words">
              {e.From === "*" ? (
                <span className="text-muted-foreground">{readable(e.Text)}</span>
              ) : e.From === "" ? (
                <span className="font-mono text-[13px] text-muted-foreground">{e.To && `to ${e.To}: `}{e.Text}</span>
              ) : (
                <><span className="font-medium">{e.From}</span> <span className="text-foreground/80">{readable(e.Text)}</span></>
              )}
            </div>
          </div>
        ))}
        <div ref={end} />
      </div>

      <form onSubmit={send} className="sticky bottom-16 flex gap-2 border-t bg-background p-3">
        <Input value={line} onChange={e => setLine(e.target.value)} placeholder="/msg Bot xdcc list" disabled={!net}
          autoCapitalize="off" autoComplete="off" aria-label="Command" />
        <Button size="icon-lg" aria-label="Send" disabled={!net || !line.trim()}><SendHorizontal /></Button>
      </form>
    </div>
  )
}
