import { useEffect, useState } from "react"
import { Hash, Link, Lock, Pencil, Plug, Plus, Server, ServerOff, ShieldOff, Terminal, Trash2, Unplug, X } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Button } from "@/components/ui/button"
import { DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Sheet } from "./sheet"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { api, url, type Channel, type Dccd, type Network } from "@/lib/api"
import { parseIrcUrl, type IrcLink } from "@/lib/format"
import { cn } from "@/lib/utils"
import { toast } from "sonner"
import { act, Field, ScreenHeader, useConfirm } from "./common"

const blank: Network = {
  Name: "", Host: "", Port: 6697, TLS: true, TLSInsecure: false, Servers: [], Nick: "", Login: "", SASLUser: "", SASLPass: "", ServerPass: "", NickServPass: "",
  Commands: [], JoinFirst: [], Channels: [], Disabled: false, Connected: false, Idle: false, CurrentNick: "", Joined: null,
  HasSASLPass: false, HasNickServPass: false, HasServerPass: false,
}

/** A new network for a server you found (irc:// link, search result): name guessed, your usual nick filled in. */
export function prefilled(s: Dccd, link: IrcLink): Network {
  const guess = link.host.split(".").at(-2) ?? link.host // irc.example.net -> example
  return {
    ...blank, Name: s.networks.some(n => n.Name === guess) ? link.host : guess, Nick: s.networks[0]?.Nick ?? "",
    Host: link.host, Port: link.port, TLS: link.tls, Channels: link.channel ? [{ Name: link.channel, Key: link.key }] : [],
  }
}

type Secret = "SASLPass" | "NickServPass" | "ServerPass"
type Forget = { [K in Secret as `Forget${K}`]?: boolean }

// Empty password fields keep the saved ones; Forget* clears them.
export const saveNetwork = (n: Network & Forget) => {
  const { Name, Connected: _c, Idle: _i, CurrentNick: _n, Joined: _j, HasSASLPass: _hs, HasNickServPass: _hn, HasServerPass: _hp, ...body } = n
  return api("PUT", `/api/networks/${encodeURIComponent(Name)}`, body)
}

export function NetworksScreen({ s, openConsole, onLink }: { s: Dccd; openConsole: (network: string, channel?: string) => void; onLink: (l: IrcLink) => void }) {
  const [editing, setEditing] = useState<Network | null>(null)

  return (
    <>
      <ScreenHeader title="Networks">
        <Button className="hidden lg:inline-flex" onClick={() => setEditing(blank)}><Plus />Add network</Button>
      </ScreenHeader>

      <div className="px-4 pb-4 lg:px-6"><PasteLink onLink={onLink} /></div>

      <div className="grid gap-3 px-4 pb-20 lg:grid-cols-2 lg:px-6 lg:pb-6">
        {s.networks.map(n => {
          const status = n.Disabled ? "Disconnected, stays off until you connect" : n.Connected ? `Connected as ${n.CurrentNick}` : n.Idle ? "Disconnected" : "Connecting…"
          const tone = n.Disabled || n.Idle ? "bg-muted-foreground" : n.Connected ? "bg-emerald-500" : "bg-destructive"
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
              {!!n.JoinFirst?.length && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {n.JoinFirst.map(c => (
                    <button key={c.Name} type="button" onClick={() => openConsole(n.Name, c.Name)} title={`Joined first: the network requires it. Open ${c.Name} in the console`} className="inline-flex items-center gap-0.5 rounded-md border border-dashed px-2 py-0.5 text-xs hover:bg-muted">
                      <span className="mr-1 text-muted-foreground">first</span><Hash className="size-3" />{c.Name.replace(/^#/, "")}{c.Key && <Lock className="ml-0.5 size-3 text-muted-foreground" />}
                    </button>
                  ))}
                </div>
              )}
              <BotChannels n={n} open={c => openConsole(n.Name, c)} />
              <div className="mt-3 flex gap-2 border-t pt-3">
                <Button variant="outline" size="sm" onClick={() => setEditing(n)}><Pencil />Edit</Button>
                <Button variant="outline" size="sm" onClick={() => openConsole(n.Name)}><Terminal />Console</Button>
                {n.Disabled || n.Idle
                  ? <Button size="sm" className="ml-auto" onClick={() => act(saveNetwork({ ...n, Disabled: false }), `Connecting to ${n.Name}`)}><Plug />Connect</Button>
                  : <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" title="Leave the network; downloads from it wait until you connect again"
                      onClick={() => act(saveNetwork({ ...n, Disabled: true }), `Disconnected from ${n.Name}`)}><Unplug />Disconnect</Button>}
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

      </div>

      <Button size="lg" className="fixed right-4 bottom-[calc(5rem+env(safe-area-inset-bottom))] z-30 h-12 rounded-full px-5 shadow-lg md:right-[max(1rem,calc(50vw-21rem))] lg:hidden"
        onClick={() => setEditing(blank)}>
        <Plus />Add network
      </Button>

      <NetworkForm s={s} network={editing} onClose={() => setEditing(null)} />
    </>
  )
}

const loginHelp: Record<Network["Login"], string> = {
  "": "Only needed if you registered your nick. Some bots only serve registered users.",
  sasl: "Logs in while connecting. Preferred when the network supports it.",
  pass: "A password for the server itself, sent before anything else. Some networks use it for your account too.",
  nickserv: "Sends IDENTIFY to NickServ right after connecting, for networks without SASL.",
  "nickserv-cmd": "Same, with the server's NICKSERV command. Use it if the network asks for /nickserv identify.",
}

/** Add or edit a network. onSaved, if set, runs after a successful save (e.g. to queue the pack that needed it). */
export function NetworkForm({ s, network, onClose, onSaved, purpose, saveLabel }: {
  s: Dccd; network: Network | null; onClose: () => void; onSaved?: (n: Network) => void
  purpose?: string // why the form opened, e.g. the pack that needs this network
  saveLabel?: string
}) {
  const [n, setN] = useState<Network>(blank)
  const [first, setFirst] = useState("")
  const [servers, setServers] = useState("")
  const [commands, setCommands] = useState("")
  const noForget = { SASLPass: false, NickServPass: false, ServerPass: false }
  const [forget, setForget] = useState<Record<Secret, boolean>>(noForget)
  const del = useConfirm()
  const isNew = !!network && !s.networks.some(x => x.Name === network.Name)

  useEffect(() => {
    if (!network) return
    setN(network)
    setForget(noForget)
    const lines = (l: Channel[] | null) => (l ?? []).map(c => `${c.Name} ${c.Key}`.trim()).join("\n")
    setFirst(lines(network.JoinFirst))
    setServers((network.Servers ?? []).join("\n"))
    setCommands((network.Commands ?? []).join("\n"))
  }, [network])

  const set = <K extends keyof Network>(k: K, v: Network[K]) => setN(prev => ({ ...prev, [k]: v }))

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const parse = (s: string) => s.split("\n").map(l => l.trim().split(/\s+/)).filter(p => p[0])
      .map(([name, Key = ""]) => ({ Name: name.startsWith("#") ? name : `#${name}`, Key }))
    const list = (s: string) => s.split("\n").map(l => l.trim()).filter(Boolean)
    const JoinFirst = parse(first)
    const Channels = (n.Channels ?? []).filter(c => !JoinFirst.some(f => f.Name.toLowerCase() === c.Name.toLowerCase())) // listed once, as join first
    const body = {
      ...n, Channels, JoinFirst, Servers: list(servers), Commands: list(commands),
      ForgetSASLPass: forget.SASLPass && !n.SASLPass, ForgetNickServPass: forget.NickServPass && !n.NickServPass, ForgetServerPass: forget.ServerPass && !n.ServerPass,
    }
    if (await act(saveNetwork(body), isNew ? `Added ${n.Name}, connecting` : `Saved ${n.Name}`)) { onSaved?.({ ...n, Channels }); onClose() }
  }

  const text = (k: "Host" | "Nick" | "SASLUser" | Secret, extra: React.ComponentProps<typeof Input> = {}) => (
    <Input id={`net-${k}`} value={n[k]} onChange={e => set(k, e.target.value)} autoCapitalize="off" spellCheck={false} {...extra} />
  )
  // Saved passwords stay on the server: the field starts empty, and empty keeps the saved one.
  const secret = (k: Secret) => {
    const has = n[`Has${k}`]
    return (
      <>
        {text(k, { type: "password", autoComplete: "new-password", placeholder: has && !forget[k] ? "Saved" : "" })}
        {has && !n[k] && (
          <button type="button" className="text-xs text-muted-foreground underline underline-offset-2"
            onClick={() => setForget(f => ({ ...f, [k]: !f[k] }))}>
            {forget[k] ? "Removed when you save. Undo" : "Remove saved password"}
          </button>
        )}
      </>
    )
  }

  return (
    <Sheet open={!!network} onOpenChange={o => !o && onClose()}>
      <form onSubmit={submit}>
        <DrawerHeader>
          <DrawerTitle>{isNew ? "Add network" : `Edit ${network?.Name}`}</DrawerTitle>
          <DrawerDescription className="[overflow-wrap:anywhere]">
            {purpose ?? (isNew ? "PackRate connects as soon as you add it."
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
            {n.TLS && (
              <label className="flex items-center gap-3 rounded-lg border p-3">
                <ShieldOff className="size-4 shrink-0" />
                <span className="flex-1 text-sm">
                  Accept invalid certificates
                  <span className="block text-xs text-muted-foreground">Only for a server with a self-signed or expired certificate. Still encrypted, but anyone in between could pose as the server.</span>
                </span>
                <Switch checked={n.TLSInsecure} onCheckedChange={v => set("TLSInsecure", v)} />
              </label>
            )}
            <Field id="net-servers" label="Other servers (optional)" help="More addresses of the same network, one per line, as host:port. When a server can't be reached, PackRate tries the next one.">
              <Textarea id="net-servers" rows={2} className="font-mono text-[13px]" placeholder="irc.example.eu:6667"
                value={servers} onChange={e => setServers(e.target.value)} autoCapitalize="off" spellCheck={false} />
            </Field>
          </section>

          <section className="space-y-4">
            <Field id="net-Nick" label="Nick" help="Your name on this network. If it's taken, PackRate adds an underscore.">
              {text("Nick", { required: true, placeholder: "packrate_user" })}
            </Field>
          </section>

          <section className="space-y-4">
            <Field id="net-login" label="Login method" help={loginHelp[n.Login]}>
              <Select value={n.Login || "none"} onValueChange={v => set("Login", v === "none" ? "" : v as Network["Login"])}>
                <SelectTrigger id="net-login" className="w-full"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  <SelectItem value="sasl">SASL (account + password)</SelectItem>
                  <SelectItem value="pass">Server password (/PASS)</SelectItem>
                  <SelectItem value="nickserv">NickServ (/MSG NickServ + password)</SelectItem>
                  <SelectItem value="nickserv-cmd">NickServ (/NICKSERV + password)</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            {n.Login === "sasl" && (
              <div className="grid grid-cols-2 gap-3">
                <Field id="net-SASLUser" label="Account">{text("SASLUser", { autoComplete: "off" })}</Field>
                <Field id="net-SASLPass" label="Password">{secret("SASLPass")}</Field>
              </div>
            )}
            {n.Login === "pass" && <Field id="net-ServerPass" label="Server password">{secret("ServerPass")}</Field>}
            {(n.Login === "nickserv" || n.Login === "nickserv-cmd") && <Field id="net-NickServPass" label="NickServ password">{secret("NickServPass")}</Field>}
          </section>

          <section className="space-y-4">
            <Field id="net-commands" label="Connect commands (optional)" help="Sent on every connect, after logging in and before joining channels, one per line. Use it when a bot must invite you, e.g. msg Bot invite me password. PackRate joins a channel as soon as it's invited.">
              <Textarea id="net-commands" rows={2} className="font-mono text-[13px]" placeholder="msg Bot invite me password"
                value={commands} onChange={e => setCommands(e.target.value)} autoCapitalize="off" spellCheck={false} />
            </Field>
            <Field id="net-first" label="Join first" help="Only if the network requires it: channels you must be in before any bot sends to you, such as a #news channel named in the network's rules. Joined before the bot channels; packs wait until you're in. Usually empty.">
              <Textarea id="net-first" rows={2} className="font-mono text-[13px]" placeholder="#news"
                value={first} onChange={e => setFirst(e.target.value)} autoCapitalize="off" spellCheck={false} />
            </Field>
          </section>
        </div>
        <DrawerFooter>
          <Button size="lg" type="submit"><Server />{saveLabel ?? (onSaved ? "Add and get the pack" : isNew ? "Add and connect" : "Save")}</Button>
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

const REGISTERED = "packrate-irc-links" // localStorage: browsers can't tell a page whether it is the handler

/** Settings section: make irc:// links clicked on other sites (xdcc.eu...) open in PackRate. */
export function IrcLinks() {
  const [done, setDone] = useState(() => localStorage.getItem(REGISTERED) === "1")
  const supported = "registerProtocolHandler" in navigator
  const secure = window.isSecureContext
  const chrome = /Chrome\//.test(navigator.userAgent)

  function register() {
    try {
      for (const scheme of ["irc", "ircs"]) navigator.registerProtocolHandler(scheme, `${url("/open")}?url=%s`)
      localStorage.setItem(REGISTERED, "1")
      setDone(true)
      toast.success("Now allow it in your browser", {
        description: chrome ? "Click the handler icon at the right of the address bar and choose Allow. It's listed in chrome://settings/handlers."
          : "Accept the prompt your browser shows.",
        duration: 15000,
      })
    } catch (e) {
      toast.error(`Your browser refused: ${e instanceof Error ? e.message : e}`)
    }
  }
  return (
    <section className="space-y-2">
      <h2 className="font-medium">irc:// links</h2>
      <p className="text-sm text-muted-foreground">
        Click an irc:// link on a site like xdcc.eu and PackRate opens: it joins that channel (adding the network first if it's new)
        and opens Add packs, ready for the bot and pack number.
      </p>

      {supported && secure && (done
        ? <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm"><Link className="size-4 text-emerald-600" />Set up in this browser.
            <button type="button" className="text-xs text-muted-foreground underline underline-offset-2" onClick={register}>Set up again</button></p>
        : <Button type="button" variant="outline" onClick={register}><Link />Open irc:// links in PackRate</Button>)}
      {!secure && (
        <div className="rounded-lg bg-muted/60 p-3 text-xs text-muted-foreground">
          <p className="font-medium text-foreground">Not available on this address yet</p>
          <p className="mt-1">Browsers only let HTTPS pages (or localhost) open links, and PackRate is open over plain HTTP at <span className="font-mono">{location.origin}</span>. Either:</p>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>serve PackRate over HTTPS (TLS certificate, or a reverse proxy), then come back here, or</li>
            {chrome && <li>in Chrome, open <span className="font-mono">chrome://flags/#unsafely-treat-insecure-origin-as-secure</span>, add <span className="font-mono">{location.origin}</span>, enable it and relaunch.</li>}
          </ul>
        </div>
      )}
      {secure && !supported && <p className="text-xs text-muted-foreground">This browser can't open links in web apps (phones can't; desktop Chrome, Edge and Firefox can). Paste them at the top of Networks instead.</p>}
      {(supported && secure) && <p className="text-xs text-muted-foreground">You can also paste a link at the top of Networks.</p>}
    </section>
  )
}

/** Networks screen: paste an irc:// link copied from a pack list site. */
function PasteLink({ onLink }: { onLink: (l: IrcLink) => void }) {
  const [paste, setPaste] = useState("")
  function open(e: React.FormEvent) {
    e.preventDefault()
    const l = parseIrcUrl(paste)
    if (!l) { toast.error("That isn't an irc:// link"); return }
    setPaste("")
    onLink(l)
  }
  return (
    <form onSubmit={open} className="space-y-1.5">
      <div className="flex gap-2">
        <Input value={paste} onChange={e => setPaste(e.target.value)} placeholder="Paste an irc:// link" aria-label="irc:// link"
          autoCapitalize="off" spellCheck={false} className="font-mono text-[13px]" />
        <Button type="submit" variant="secondary" disabled={!paste.trim()}><Link />Open</Button>
      </div>
      <p className="text-xs text-muted-foreground">From a site like xdcc.eu: PackRate joins the channel (adding the network if it's new) and opens Add packs.</p>
    </form>
  )
}

/** The channels where this network's bots listen: joined on every connect. Removing one leaves it right away. */
function BotChannels({ n, open }: { n: Network; open: (channel: string) => void }) {
  const [adding, setAdding] = useState<string | null>(null)
  const chans = n.Channels ?? []
  const save = (Channels: Channel[], ok: string) => act(saveNetwork({ ...n, Channels }), ok)

  async function add(e: React.FormEvent) {
    e.preventDefault()
    const [name, Key = ""] = (adding ?? "").trim().split(/\s+/)
    if (!name) return setAdding(null)
    const Name = name.startsWith("#") ? name : `#${name}`
    if (chans.some(c => c.Name.toLowerCase() === Name.toLowerCase())) return setAdding(null)
    if (await save([...chans, { Name, Key }], `Joining ${Name}`)) setAdding(null)
  }

  return (
    <div className="mt-3 space-y-1.5">
      <div className="text-xs text-muted-foreground">Bot channels</div>
      <div className="flex flex-wrap items-center gap-1.5">
        {chans.map(c => (
          <span key={c.Name} className="inline-flex items-center gap-0.5 rounded-md border py-0.5 pl-2 text-xs">
            <button type="button" onClick={() => open(c.Name)} title={`Open ${c.Name} in the console`} className="inline-flex items-center gap-0.5 hover:underline">
              <Hash className="size-3" />{c.Name.replace(/^#/, "")}{c.Key && <Lock className="ml-0.5 size-3 text-muted-foreground" />}
            </button>
            <button type="button" aria-label={`Leave ${c.Name}`} title={`Leave ${c.Name}`} className="ml-0.5 rounded px-1 text-muted-foreground hover:text-foreground"
              onClick={() => save(chans.filter(x => x !== c), `Left ${c.Name}`)}><X className="size-3" /></button>
          </span>
        ))}
        {adding === null ? (
          <Button variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => setAdding("")}><Plus className="size-3" />Add channel</Button>
        ) : (
          <form onSubmit={add} className="flex items-center gap-1">
            <Input autoFocus aria-label="Channel to add" placeholder="#channel key" className="h-7 w-36 text-xs" autoCapitalize="off" spellCheck={false}
              value={adding} onChange={e => setAdding(e.target.value)} onKeyDown={e => e.key === "Escape" && setAdding(null)} />
            <Button type="submit" size="sm" className="h-7">Join</Button>
          </form>
        )}
      </div>
      {!chans.length && adding === null && <p className="text-xs text-muted-foreground">Where bots listen. Queueing from Search or a link adds one.</p>}
    </div>
  )
}
