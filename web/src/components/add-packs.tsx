import { useEffect, useState } from "react"
import { CircleCheck, CircleX, ListPlus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Drawer, DrawerContent, DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Textarea } from "@/components/ui/textarea"
import { api, type Dccd } from "@/lib/api"
import { busy, name, parseRequest } from "@/lib/format"
import { cn } from "@/lib/utils"
import { act } from "./common"

export function AddPacks({ s, open, onOpenChange, initialNetwork, initialChannel }: {
  s: Dccd
  open: boolean
  onOpenChange: (o: boolean) => void
  initialNetwork?: string
  initialChannel?: string
}) {
  const [network, setNetwork] = useState("")
  const [channel, setChannel] = useState("")
  const [text, setText] = useState("")

  useEffect(() => {
    if (!open) return
    setNetwork(n => initialNetwork ?? (s.networks.some(x => x.Name === n) ? n : s.networks[0]?.Name ?? ""))
    if (initialChannel !== undefined) setChannel(initialChannel)
  }, [open, initialNetwork, initialChannel, s.networks])

  const lines = text.split("\n").filter(l => l.trim())
  const parsed = lines.map(l => ({ line: l, req: parseRequest(l) }))
  const good = parsed.filter(p => p.req).length

  /** What a new request from bot will wait behind, if anything. */
  function waitsFor(bot: string, index: number): string {
    const lc = bot.toLowerCase()
    const sending = s.downloads.find(d => d.Network === network && d.Bot.toLowerCase() === lc && busy(d))
    const earlier = parsed.slice(0, index).filter(p => p.req?.bot.toLowerCase() === lc).length
    if (sending) return `after ${name(sending)}`
    if (earlier) return `after #${parsed.slice(0, index).reverse().find(p => p.req?.bot.toLowerCase() === lc)!.req!.pack}`
    return ""
  }

  async function submit() {
    const ok = await act(api<{ Added: number }>("POST", "/api/downloads", { Network: network, Channel: channel, Lines: text }),
      `Queued ${good} pack${good === 1 ? "" : "s"}`)
    if (ok) { setText(""); onOpenChange(false) }
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent>
        <div className="mx-auto w-full max-w-2xl overflow-y-auto">
          <DrawerHeader>
            <DrawerTitle>Add packs</DrawerTitle>
            <DrawerDescription>Paste the request lines from a pack list, one per line.</DrawerDescription>
          </DrawerHeader>

          {s.networks.length === 0 ? (
            <p className="px-4 pb-6 text-sm text-muted-foreground">Add a network first, on the Networks screen.</p>
          ) : (
            <div className="space-y-4 px-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>Network</Label>
                  <Select value={network} onValueChange={setNetwork}>
                    <SelectTrigger className="w-full"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {s.networks.map(n => (
                        <SelectItem key={n.Name} value={n.Name}>
                          <span className={cn("size-2 rounded-full", n.Connected ? "bg-emerald-500" : "bg-destructive")} />{n.Name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="add-channel">Join channel first</Label>
                  <Input id="add-channel" placeholder="#channel, optional" value={channel} onChange={e => setChannel(e.target.value)} />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="add-lines">Requests</Label>
                <Textarea id="add-lines" rows={4} className="font-mono text-[13px]" autoFocus
                  placeholder="/msg Bot|01 xdcc send #12" value={text} onChange={e => setText(e.target.value)} />
              </div>
              {parsed.length > 0 && (
                <ul className="space-y-1.5 text-sm">
                  {parsed.map(({ line, req }, i) => req ? (
                    <li key={i} className="flex items-center gap-2">
                      <CircleCheck className="size-4 shrink-0 text-emerald-600" />
                      <span className="shrink-0">Pack #{req.pack} from {req.bot}</span>
                      <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">{waitsFor(req.bot, i)}</span>
                    </li>
                  ) : (
                    <li key={i} className="flex items-center gap-2 text-muted-foreground">
                      <CircleX className="size-4 shrink-0 text-destructive" />
                      <span className="truncate">Skipped, not a pack request: {line}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          <DrawerFooter>
            <Button size="lg" disabled={!good || !network} onClick={submit}>
              <ListPlus />{good ? `Queue ${good} pack${good === 1 ? "" : "s"}` : "Nothing to queue yet"}
            </Button>
          </DrawerFooter>
        </div>
      </DrawerContent>
    </Drawer>
  )
}
