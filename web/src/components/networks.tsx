import { useEffect, useState } from "react"
import { Hash, Link, Lock, Pencil, Plug, Plus, Server, ServerOff, Terminal, Trash2, Unplug } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Sheet } from "./sheet"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api, type Dccd, type Network } from "@/lib/api"
import { parseIrcUrl, type IrcLink } from "@/lib/format"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { act, Field, ScreenHeader, useConfirm } from "./common"

const blank: Network = {
  Name: "", Host: "", Port: 6697, TLS: true, Nick: "", SASLUser: "", SASLPass: "", NickServPass: "",
  Channels: [], Disabled: false, Connected: false, CurrentNick: "", Joined: null, HasSASLPass: false, HasNickServPass: false,
}

/** A new network for a server you found (irc:// link, search result): name guessed, your usual nick filled in. */
export function prefilled(s: Dccd, link: IrcLink): Network {
  const guess = link.host.split(".").at(-2) ?? link.host // irc.example.net -> example
  return {
    ...blank, Name: s.networks.some(n => n.Name === guess) ? link.host : guess, Nick: s.networks[0]?.Nick ?? "",
    Host: link.host, Port: link.port, TLS: link.tls, Channels: link.channel ? [{ Name: link.channel, Key: link.key }] : [],
  }
}

// Empty password fields keep the saved ones; Forget* clears them.
const save = (n: Network & { ForgetSASLPass?: boolean; ForgetNickServPass?: boolean }) => {
  const { Name, Connected: _c, CurrentNick: _n, Joined: _j, HasSASLPass: _hs, HasNickServPass: _hn, ...body } = n
  return api("PUT", `/api/networks/${encodeURIComponent(Name)}`, body)
}

export function NetworksScreen({ s, openConsole, link, clearLink, onLink }: {
  s: Dccd; openConsole: (network: string) => void; link: IrcLink | null; clearLink: () => void; onLink: (l: IrcLink) => void
}) {
  const [editing, setEditing] = useState<Network | null>(null)
  const linked = link && s.networks.find(n => n.Host.toLowerCase() === link.host)
  const listed = !!linked && (linked.Channels ?? []).some(c => c.Name.toLowerCase() === link.channel.toLowerCase())

  // An irc:// link: unknown server opens a prefilled form; known server without a new channel opens its console.
  useEffect(() => {
    if (!link || (linked && link.channel && !listed)) return // that case is the join sheet below
    if (linked) openConsole(linked.Name)
    else {
      setEditing(prefilled(s, link))
    }
    clearLink()
  }, [link])

  async function join() {
    if (!link || !linked) return
    const Channels = [...(linked.Channels ?? []), { Name: link.channel, Key: link.key }]
    if (await act(save({ ...linked, Disabled: false, Channels }), `Joining ${link.channel}`)) clearLink()
  }

  return (
    <>
      <ScreenHeader title="Networks">
        <Button variant="outline" onClick={() => setEditing(blank)}><Plus />Add</Button>
      </ScreenHeader>

      <div className="grid gap-3 px-4 lg:grid-cols-2 lg:px-6">
        {s.networks.map(n => {
          const status = n.Disabled ? "Disconnected, stays off until you connect" : n.Connected ? `Connected as ${n.CurrentNick}` : "Connecting…"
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
                {n.Disabled
                  ? <Button size="sm" className="ml-auto" onClick={() => act(save({ ...n, Disabled: false }), `Connecting to ${n.Name}`)}><Plug />Connect</Button>
                  : <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" title="Leave the network; downloads from it wait until you connect again"
                      onClick={() => act(save({ ...n, Disabled: true }), `Disconnected from ${n.Name}`)}><Unplug />Disconnect</Button>}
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

        <LinkHandler onLink={onLink} />
      </div>

      <NetworkForm s={s} network={editing} onClose={() => setEditing(null)} />
      <Sheet open={!!linked && !!link?.channel && !listed} onOpenChange={o => !o && clearLink()}>
        <DrawerHeader>
          <DrawerTitle>Join {link?.channel} on {linked?.Name}?</DrawerTitle>
          <DrawerDescription>PackRate joins it now and again after every reconnect.</DrawerDescription>
        </DrawerHeader>
        <DrawerFooter>
          <Button size="lg" onClick={join}><Hash />Join {link?.channel}</Button>
          <Button size="lg" variant="ghost" onClick={clearLink}>Cancel</Button>
        </DrawerFooter>
      </Sheet>
    </>
  )
}

/** Add or edit a network. onSaved, if set, runs after a successful save (e.g. to queue the pack that needed it). */
export function NetworkForm({ s, network, onClose, onSaved, purpose }: {
  s: Dccd; network: Network | null; onClose: () => void; onSaved?: (n: Network) => void
  purpose?: string // why the form opened, e.g. the pack that needs this network
}) {
  const [n, setN] = useState<Network>(blank)
  const [chans, setChans] = useState("")
  const [forget, setForget] = useState({ SASLPass: false, NickServPass: false })
  const del = useConfirm()
  const isNew = !!network && !s.networks.some(x => x.Name === network.Name)

  useEffect(() => {
    if (!network) return
    setN(network)
    setForget({ SASLPass: false, NickServPass: false })
    setChans((network.Channels ?? []).map(c => `${c.Name} ${c.Key}`.trim()).join("\n"))
  }, [network])

  const set = <K extends keyof Network>(k: K, v: Network[K]) => setN(prev => ({ ...prev, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const Channels = chans.split("\n").map(l => l.trim().split(/\s+/)).filter(p => p[0])
      .map(([name, Key = ""]) => ({ Name: name.startsWith("#") ? name : `#${name}`, Key }))
    const body = { ...n, Channels, ForgetSASLPass: forget.SASLPass && !n.SASLPass, ForgetNickServPass: forget.NickServPass && !n.NickServPass }
    if (await act(save(body),isNew ? `Added ${n.Name}, connecting` : `Saved ${n.Name}`)) { onSaved?.({ ...n, Channels }); onClose() }
  }

  const text = (k: "Host" | "Nick" | "SASLUser" | "SASLPass" | "NickServPass", extra: React.ComponentProps<typeof Input> = {}) => (
    <Input id={`net-${k}`} value={n[k]} onChange={e => set(k, e.target.value)} autoCapitalize="off" spellCheck={false} {...extra} />
  )
  // Saved passwords stay on the server: the field starts empty, and empty keeps the saved one.
  const secret = (k: "SASLPass" | "NickServPass") => {
    const saved = n[k === "SASLPass" ? "HasSASLPass" : "HasNickServPass"] && !forget[k]
    return (
      <>
        {text(k, { type: "password", autoComplete: "new-password", placeholder: saved ? "Saved" : "" })}
        {n[k === "SASLPass" ? "HasSASLPass" : "HasNickServPass"] && !n[k] && (
          <button type="button" className="text-xs text-muted-foreground underline underline-offset-2"
            onClick={() => setForget(f => ({ ...f, [k]: !f[k] }))}>
            {forget[k] ? "Removed when you save. Undo" : "Remove saved password"}
          </button>
        )}
      </>
    )
  }
  const heading = (title: string, sub?: string) => (
    <div><h3 className="text-sm font-medium">{title}</h3>{sub && <p className="text-xs text-muted-foreground">{sub}</p>}</div>
  )

  return (
    <Sheet open={!!network} onOpenChange={o => !o && onClose()}>
      <form onSubmit={submit}>
        <DrawerHeader>
          <DrawerTitle>{isNew ? "Add network" : `Edit ${network?.Name}`}</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">
            {purpose ?? (isNew ? "PackRate connects as soon as you add it, and stays connected."
              : "Channel changes apply right away. Changing anything else reconnects.")}
          </DrawerDescription>
        </DrawerHeader>
        <div className="space-y-6 px-4">
          <section className="space-y-4">
            {isNew && (
              <Field id="net-name" label="Name" help="Your label for this network, shown in PackRate. Letters, digits and dashes.">
                <Input id="net-name" required placeholder="rizon" pattern="[^\s/]+" value={n.Name} onChange={e => set("Name", e.target.value)} />
              </Field>
            )}
            <div className="grid grid-cols-[minmax(0,1fr)_5.5rem] gap-3">
              <Field id="net-Host" label="Server address">{text("Host", { required: true, placeholder: "irc.rizon.net" })}</Field>
              <Field id="net-port" label="Port">
                <Input id="net-port" type="number" min={1} max={65535} inputMode="numeric" value={n.Port || ""} onChange={e => set("Port", +e.target.value)} />
              </Field>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">Listed on the network's website or in the irc:// link. The port is usually 6697 with TLS, 6667 without.</p>
            <label className="flex items-center gap-3 rounded-lg border p-3">
              <Lock className="size-4 shrink-0" />
              <span className="flex-1 text-sm">
                Encrypted connection (TLS)
                <span className="block text-xs text-muted-foreground">Keep on unless the server only accepts plain connections.</span>
              </span>
              <Switch checked={n.TLS} onCheckedChange={v => setN(p => ({ ...p, TLS: v, Port: p.Port === (v ? 6667 : 6697) ? (v ? 6697 : 6667) : p.Port }))} />
            </label>
          </section>

          <section className="space-y-4">
            <Field id="net-Nick" label="Nick" help="Your name on this network. If it's taken, PackRate adds an underscore.">
              {text("Nick", { required: true, placeholder: "packrate_user" })}
            </Field>
          </section>

          <section className="space-y-4">
            {heading("Account (optional)", "Only if you registered your nick. Some bots only serve registered users. Fill in SASL or NickServ, not both.")}
            <div className="grid grid-cols-2 gap-3">
              <Field id="net-SASLUser" label="SASL account">{text("SASLUser", { autoComplete: "off" })}</Field>
              <Field id="net-SASLPass" label="SASL password">{secret("SASLPass")}</Field>
            </div>
            <p className="-mt-2 text-xs text-muted-foreground">Logs in while connecting. Preferred when the network supports it.</p>
            <Field id="net-NickServPass" label="NickServ password" help="Sent to NickServ right after connecting, for networks without SASL.">
              {secret("NickServPass")}
            </Field>
          </section>

          <section className="space-y-4">
            <Field id="net-chans" label="Channels to join" help="Joined after every connect. Many bots only send packs to people in their channel. One per line; add the key after a space if the channel has one.">
              <Textarea id="net-chans" rows={3} className="font-mono text-[13px]" placeholder={"#channel\n#private key"}
                value={chans} onChange={e => setChans(e.target.value)} autoCapitalize="off" spellCheck={false} />
            </Field>
          </section>
        </div>
        <DrawerFooter>
          <Button size="lg" type="submit"><Server />{onSaved ? "Add and get the pack" : isNew ? "Add and connect" : "Save"}</Button>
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

/** irc:// links: register this page as the browser's handler, or paste one. */
function LinkHandler({ onLink }: { onLink: (l: IrcLink) => void }) {
  const [paste, setPaste] = useState("")
  const supported = "registerProtocolHandler" in navigator
  const secure = window.isSecureContext
  const chrome = /Chrome\//.test(navigator.userAgent)

  function register() {
    try {
      for (const scheme of ["irc", "ircs"]) navigator.registerProtocolHandler(scheme, `${location.origin}/open?url=%s`)
      toast.success("Now allow it in your browser", {
        description: chrome ? "Click the handler icon at the right of the address bar and choose Allow. It's listed in chrome://settings/handlers."
          : "Accept the prompt your browser shows.",
        duration: 15000,
      })
    } catch (e) {
      toast.error(`Your browser refused: ${e instanceof Error ? e.message : e}`)
    }
  }
  function open(e: React.FormEvent) {
    e.preventDefault()
    const l = parseIrcUrl(paste)
    if (!l) { toast.error("That isn't an irc:// link"); return }
    setPaste("")
    onLink(l)
  }

  return (
    <div className="space-y-3 rounded-xl border border-dashed p-4 text-sm lg:col-span-2">
      <div className="flex gap-3">
        <Link className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-medium">irc:// links</div>
          <p className="text-muted-foreground">Unknown servers open a filled-in form; known ones offer to join the channel.</p>
        </div>
      </div>

      {supported && secure && (
        <Button variant="outline" size="sm" onClick={register}><Link />Open irc:// links in PackRate</Button>
      )}
      {!secure && (
        <div className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Clicking links can't work on this address yet</p>
          <p className="mt-1">Browsers only let HTTPS pages (or localhost) handle links, and PackRate is open over plain HTTP at <span className="font-mono">{location.origin}</span>. Either:</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>serve PackRate over HTTPS (TLS certificate, or a reverse proxy), then come back here, or</li>
            {chrome && <li>in Chrome, open <span className="font-mono">chrome://flags/#unsafely-treat-insecure-origin-as-secure</span>, add <span className="font-mono">{location.origin}</span>, enable it and relaunch.</li>}
          </ul>
        </div>
      )}
      {secure && !supported && <p className="text-xs text-muted-foreground">This browser can't send links to web apps (desktop Chrome, Edge and Firefox can). Paste them below instead.</p>}

      <form onSubmit={open} className="flex gap-2">
        <Input value={paste} onChange={e => setPaste(e.target.value)} placeholder="Paste an irc:// link" aria-label="irc:// link"
          autoCapitalize="off" spellCheck={false} className="font-mono text-[13px]" />
        <Button type="submit" variant="secondary" disabled={!paste.trim()}>Open</Button>
      </form>
    </div>
  )
}
