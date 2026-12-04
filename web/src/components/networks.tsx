import { useEffect, useState } from "react"
import { Hash, Link, Lock, Pencil, Plus, Server, ServerOff, Terminal, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Sheet } from "./sheet"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api, type Dccd, type Network } from "@/lib/api"
import { cn } from "@/lib/utils"
import { act, ScreenHeader, useConfirm } from "./common"

const blank: Network = {
  Name: "", Host: "", Port: 6697, TLS: true, Nick: "", SASLUser: "", SASLPass: "", NickServPass: "",
  Channels: [], Disabled: false, Connected: false, CurrentNick: "", Joined: null,
}

const save = (n: Network) => {
  const { Name, Connected: _c, CurrentNick: _n, Joined: _j, ...body } = n
  return api("PUT", `/api/networks/${encodeURIComponent(Name)}`, body)
}

export function NetworksScreen({ s, openConsole }: { s: Dccd; openConsole: (network: string) => void }) {
  const [editing, setEditing] = useState<Network | null>(null)

  return (
    <>
      <ScreenHeader title="Networks">
        <Button variant="outline" onClick={() => setEditing(blank)}><Plus />Add</Button>
      </ScreenHeader>

      <div className="grid gap-3 px-4 lg:grid-cols-2 lg:px-6">
        {s.networks.map(n => {
          const status = n.Disabled ? "Off" : n.Connected ? `Connected as ${n.CurrentNick}` : "Connecting…"
          const tone = n.Disabled ? "bg-muted-foreground" : n.Connected ? "bg-emerald-500" : "bg-destructive"
          return (
            <div key={n.Name} className="rounded-xl border p-4">
              <div className="flex items-center gap-3">
                <div className="flex size-10 items-center justify-center rounded-lg bg-muted">
                  {n.Connected ? <Server className="size-5" /> : <ServerOff className="size-5" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="font-medium">{n.Name}</div>
                  <div className="flex items-center gap-1 truncate text-xs text-muted-foreground">
                    {n.TLS && <Lock className="size-3" />}{n.Host}:{n.Port}
                  </div>
                </div>
                <Switch checked={!n.Disabled} aria-label={`Connect to ${n.Name}`}
                  onCheckedChange={on => act(save({ ...n, Disabled: !on }), on ? `Connecting to ${n.Name}` : `Disconnected from ${n.Name}`)} />
              </div>
              <div className={cn("mt-3 flex items-center gap-1.5 text-xs", n.Connected ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground")}>
                <span className={cn("size-2 rounded-full", tone)} />{status}
              </div>
              {!!n.Channels?.length && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {n.Channels.map(c => (
                    <span key={c.Name} className="inline-flex items-center gap-0.5 rounded-md border px-2 py-0.5 text-xs">
                      <Hash className="size-3" />{c.Name.replace(/^#/, "")}{c.Key && <Lock className="ml-0.5 size-3 text-muted-foreground" />}
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-3 flex gap-2 border-t pt-3">
                <Button variant="outline" size="sm" onClick={() => setEditing(n)}><Pencil />Edit</Button>
                <Button variant="outline" size="sm" onClick={() => openConsole(n.Name)}><Terminal />Console</Button>
              </div>
            </div>
          )
        })}

        {!s.networks.length && (
          <div className="flex flex-col items-center gap-3 py-12 text-center text-sm text-muted-foreground lg:col-span-2">
            <Server className="size-6" />
            No networks yet. Add the IRC network your bots are on.
            <Button onClick={() => setEditing(blank)}><Plus />Add network</Button>
          </div>
        )}

        <div className="flex gap-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground lg:col-span-2">
          <Link className="mt-0.5 size-4 shrink-0" />
          <span>Opening an <span className="font-mono text-xs">irc://</span> link in your browser adds its network and joins its channel.</span>
        </div>
      </div>

      <NetworkForm s={s} network={editing} onClose={() => setEditing(null)} />
    </>
  )
}

function NetworkForm({ s, network, onClose }: { s: Dccd; network: Network | null; onClose: () => void }) {
  const [n, setN] = useState<Network>(blank)
  const [chans, setChans] = useState("")
  const del = useConfirm()
  const isNew = !!network && !s.networks.some(x => x.Name === network.Name)

  useEffect(() => {
    if (!network) return
    setN(network)
    setChans((network.Channels ?? []).map(c => `${c.Name} ${c.Key}`.trim()).join("\n"))
  }, [network])

  const set = <K extends keyof Network>(k: K, v: Network[K]) => setN(prev => ({ ...prev, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const Channels = chans.split("\n").map(l => l.trim().split(/\s+/)).filter(p => p[0])
      .map(([name, Key = ""]) => ({ Name: name.startsWith("#") ? name : `#${name}`, Key }))
    if (await act(save({ ...n, Channels }), `Saved ${n.Name}, connecting`)) onClose()
  }

  const field = (k: "Host" | "Nick" | "SASLUser" | "SASLPass" | "NickServPass", lbl: string, extra: React.ComponentProps<typeof Input> = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`net-${k}`}>{lbl}</Label>
      <Input id={`net-${k}`} value={n[k]} onChange={e => set(k, e.target.value)} {...extra} />
    </div>
  )

  return (
    <Sheet open={!!network} onOpenChange={o => !o && onClose()}>
        <form onSubmit={submit}>
          <DrawerHeader>
            <DrawerTitle>{isNew ? "Add network" : `Edit ${network?.Name}`}</DrawerTitle>
            <DrawerDescription>Saving reconnects with the new settings.</DrawerDescription>
          </DrawerHeader>
          <div className="grid gap-3 px-4 lg:grid-cols-2 lg:px-6">
            {isNew && (
              <div className="space-y-1.5">
                <Label htmlFor="net-name">Name</Label>
                <Input id="net-name" required placeholder="rizon" value={n.Name} onChange={e => set("Name", e.target.value)} />
              </div>
            )}
            <div className="grid grid-cols-[1fr_6rem] gap-3">
              {field("Host", "Server", { required: true, placeholder: "irc.example.net", autoCapitalize: "off" })}
              <div className="space-y-1.5">
                <Label htmlFor="net-port">Port</Label>
                <Input id="net-port" type="number" min={1} max={65535} value={n.Port || ""} onChange={e => set("Port", +e.target.value)} />
              </div>
            </div>
            <label className="flex items-center justify-between rounded-lg border p-3 text-sm">
              <span className="flex items-center gap-2"><Lock className="size-4" />Use TLS</span>
              <Switch checked={n.TLS} onCheckedChange={v => setN(p => ({ ...p, TLS: v, Port: p.Port === (v ? 6667 : 6697) ? (v ? 6697 : 6667) : p.Port }))} />
            </label>
            {field("Nick", "Nick", { required: true, autoCapitalize: "off" })}
            <div className="grid grid-cols-2 gap-3">
              {field("SASLUser", "SASL user", { autoComplete: "off", autoCapitalize: "off" })}
              {field("SASLPass", "SASL password", { type: "password", autoComplete: "new-password" })}
            </div>
            {field("NickServPass", "NickServ password", { type: "password", autoComplete: "new-password" })}
            <div className="space-y-1.5">
              <Label htmlFor="net-chans">Channels to join</Label>
              <Textarea id="net-chans" rows={3} className="font-mono text-[13px]" placeholder={"#channel\n#private key"}
                value={chans} onChange={e => setChans(e.target.value)} autoCapitalize="off" />
              <p className="text-xs text-muted-foreground">One per line. Add the key after a space if the channel needs one.</p>
            </div>
          </div>
          <DrawerFooter>
            <Button size="lg" type="submit"><Server />{isNew ? "Add and connect" : "Save and reconnect"}</Button>
            {!isNew && network && (
              <Button size="lg" type="button" variant={del.armed ? "destructive" : "ghost"} className={cn(!del.armed && "text-destructive")}
                onClick={() => del.run(() => act(api("DELETE", `/api/networks/${encodeURIComponent(network.Name)}`), `Deleted ${network.Name}`).then(ok => ok && onClose()))}>
                <Trash2 />{del.armed ? `Tap again to delete ${network.Name}` : "Delete network"}
              </Button>
            )}
          </DrawerFooter>
        </form>
    </Sheet>
  )
}
