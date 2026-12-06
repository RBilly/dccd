import { useEffect, useState } from "react"
import { ClipboardPaste, FolderOpen, ListPlus, Plus, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Sheet } from "./sheet"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api, type Dccd } from "@/lib/api"
import { busy, name, parsePacks, parseRequest } from "@/lib/format"
import { cn } from "@/lib/utils"
import { act, Field } from "./common"

type Req = { bot: string; pack: number }

export function AddPacks({ s, open, onOpenChange, initialNetwork, initialChannel, note }: {
  s: Dccd
  open: boolean
  onOpenChange: (o: boolean) => void
  initialNetwork?: string
  note?: string // why it opened, e.g. after an irc:// link joined a channel
  initialChannel?: string
}) {
  const [network, setNetwork] = useState("")
  const [channel, setChannel] = useState("") // where the bot listens; joined before asking it
  const [bot, setBot] = useState("")
  const [packs, setPacks] = useState("")
  const [added, setAdded] = useState<Req[]>([]) // from pastes and "Add another bot"

  const firstChannel = (name: string) => s.networks.find(n => n.Name === name)?.Channels?.[0]?.Name ?? ""
  function pickNetwork(name: string) {
    setNetwork(name)
    setChannel(firstChannel(name))
  }

  // On open: the link's network and channel if any, else the last network used (or the first) and its first bot channel.
  useEffect(() => {
    if (!open) return
    const name = initialNetwork ?? (s.networks.some(x => x.Name === network) ? network : s.networks[0]?.Name ?? "")
    setNetwork(name)
    setChannel(initialChannel || firstChannel(name))
  }, [open, initialNetwork, initialChannel]) // eslint-disable-line react-hooks/exhaustive-deps

  // What's typed in the fields counts without an extra step.
  const nums = packs.trim() ? parsePacks(packs) : null
  const typed: Req[] = bot.trim() && nums ? nums.map(pack => ({ bot: bot.trim(), pack })) : []
  const all = [...added, ...typed]
  const net = s.networks.find(n => n.Name === network)
  const botChans = (net?.Channels ?? []).map(c => c.Name)
  const knownBots = [...new Set(s.downloads.filter(d => d.Network === network).map(d => d.Bot))]

  /** What a new request will wait behind, if anything: one pack at a time per bot. */
  function waitsFor(r: Req, index: number): string {
    const lc = r.bot.toLowerCase()
    const sending = s.downloads.find(d => d.Network === network && d.Bot.toLowerCase() === lc && busy(d))
    if (sending) return `after ${name(sending)}`
    const before = all.slice(0, index).reverse().find(x => x.bot.toLowerCase() === lc)
    return before ? `after #${before.pack}` : ""
  }

  /** Pasting "/msg Bot xdcc send #12" lines anywhere in the form adds them all. */
  function onPaste(e: React.ClipboardEvent) {
    const lines = e.clipboardData.getData("text").split(/\r?\n/).filter(l => l.trim())
    const reqs = lines.map(parseRequest).filter(r => r !== null)
    if (!reqs.length) return // ordinary paste, e.g. a bot name
    e.preventDefault()
    setAdded(prev => [...prev, ...reqs.filter(r => !prev.some(p => p.bot === r.bot && p.pack === r.pack))])
    const skipped = lines.length - reqs.length
    if (skipped) toast.warning(`Skipped ${skipped} line${skipped > 1 ? "s" : ""} that ${skipped > 1 ? "aren't pack requests" : "isn't a pack request"}`)
  }

  function addAnother() {
    setAdded(prev => [...prev, ...typed])
    setBot(""); setPacks("")
  }

  function remove(i: number) {
    if (i < added.length) setAdded(prev => prev.filter((_, j) => j !== i))
    else setPacks("") // a typed one
  }

  async function submit(e?: React.FormEvent) {
    e?.preventDefault()
    if (!all.length || !network) return
    const Lines = all.map(r => `/msg ${r.bot} xdcc send #${r.pack}`).join("\n")
    const ok = await act(api("POST", "/api/downloads", { Network: network, Channel: channel.trim() && !/^[#&+!]/.test(channel.trim()) ? `#${channel.trim()}` : channel.trim(), Lines }),
      `Queued ${all.length} pack${all.length === 1 ? "" : "s"}`)
    if (ok) { setAdded([]); setPacks(""); onOpenChange(false) }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <form onSubmit={submit} onPaste={onPaste}>
        <DrawerHeader>
          <DrawerTitle>Add packs</DrawerTitle>
          <DrawerDescription>{note ?? "Enter the bot and pack numbers from a pack list."}</DrawerDescription>
        </DrawerHeader>

        {s.networks.length === 0 ? (
          <p className="px-4 pb-6 text-sm text-muted-foreground">Add a network first, on the Networks screen.</p>
        ) : (
          <div className="space-y-4 px-4">
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              <Field id="add-network" label="Network">
                <Select value={network} onValueChange={pickNetwork}>
                  <SelectTrigger id="add-network" className="w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {s.networks.map(n => (
                      <SelectItem key={n.Name} value={n.Name}>
                        <span className={cn("size-2 rounded-full", n.Connected ? "bg-emerald-500" : n.Idle ? "bg-muted-foreground/50" : "bg-destructive")} />{n.Name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field id="add-channel" label="Channel">
                <Input id="add-channel" list="add-channels" placeholder="#channel" autoCapitalize="off" spellCheck={false} autoComplete="off"
                  value={channel} onChange={e => setChannel(e.target.value)} />
                <datalist id="add-channels">{botChans.map(c => <option key={c} value={c} />)}</datalist>
              </Field>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">
              Where the bot listens: bots only send to people in their channel. Pick one of the network's bot channels or type a new one; it's added to the list.
            </p>
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-3">
              <Field id="add-bot" label="Bot">
                <Input id="add-bot" list="add-bots" placeholder="Bot|01" autoCapitalize="off" spellCheck={false} autoComplete="off"
                  value={bot} onChange={e => setBot(e.target.value)} />
                <datalist id="add-bots">{knownBots.map(b => <option key={b} value={b} />)}</datalist>
              </Field>
              <Field id="add-packs" label="Pack numbers">
                <Input id="add-packs" placeholder="12" inputMode="text" autoComplete="off" aria-invalid={!!packs.trim() && !nums}
                  value={packs} onChange={e => setPacks(e.target.value)} />
              </Field>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">
              {packs.trim() && !nums ? <span className="text-destructive">Use numbers like 12, 15, 20-22 (ranges up to 100 packs).</span>
                : "Several packs: 12, 15, 20-22."}
            </p>

            <div className="flex items-start gap-2 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">
              <ClipboardPaste className="size-4 shrink-0" />
              <span>Copied <span className="font-mono">/msg Bot xdcc send #12</span> lines from a pack list? Paste them anywhere in this form; any number of lines and bots.</span>
            </div>

            {all.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label>To queue</Label>
                  {typed.length > 0 && <Button type="button" variant="ghost" size="sm" onClick={addAnother}><Plus />Add another bot</Button>}
                </div>
                <ul className="divide-y rounded-lg border text-sm">
                  {all.map((r, i) => (
                    <li key={`${r.bot}#${r.pack}#${i}`} className="flex items-center gap-2 py-1.5 pr-1 pl-3">
                      <div className="min-w-0 flex-1">
                        <div className="truncate">Pack #{r.pack} <span className="text-muted-foreground">from {r.bot}</span></div>
                        {waitsFor(r, i) && <div className="truncate text-xs text-muted-foreground">Starts {waitsFor(r, i)}</div>}
                      </div>
                      <Button type="button" variant="ghost" size="icon-sm" aria-label={`Don't queue pack #${r.pack}`} onClick={() => remove(i)}><X /></Button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

          </div>
        )}

        <DrawerFooter>
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <FolderOpen className="size-3.5 shrink-0" /><span className="truncate">Saved to <span className="font-mono">{s.downloadDir}</span></span>
          </p>
          <Button size="lg" type="submit" disabled={!all.length || !network}>
            <ListPlus />{all.length ? `Queue ${all.length} pack${all.length === 1 ? "" : "s"}` : "Enter a bot and a pack number"}
          </Button>
        </DrawerFooter>
      </form>
    </Sheet>
  )
}
