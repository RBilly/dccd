import { useState } from "react"
import { Check, Download as DownloadIcon, Loader2, Plus, Search as SearchIcon, SearchX, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DrawerDescription, DrawerFooter, DrawerHeader, DrawerTitle } from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { api, Unauthorized, type Dccd, type Network, type SearchResult } from "@/lib/api"
import { cn } from "@/lib/utils"
import { act, ScreenHeader } from "./common"
import { NetworkForm, prefilled } from "./networks"
import { Sheet } from "./sheet"

type Sort = "gets" | "size" | "name"
const PAGE = 100

export function SearchScreen({ s }: { s: Dccd }) {
  const [q, setQ] = useState("")
  const [results, setResults] = useState<SearchResult[] | null>(null)
  const [searched, setSearched] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [sort, setSort] = useState<Sort>("gets")
  const [mine, setMine] = useState(false)
  const [shown, setShown] = useState(PAGE)
  const [picked, setPicked] = useState<SearchResult | null>(null) // details sheet
  const [pending, setPending] = useState<{ r: SearchResult; net: Network } | null>(null) // waits for its network to be added

  const netFor = (r: SearchResult) => s.networks.find(n => n.Host.toLowerCase() === r.Host)
  const already = (r: SearchResult) => {
    const net = netFor(r)
    return !!net && s.downloads.some(d => d.Network === net.Name && d.Bot.toLowerCase() === r.Bot.toLowerCase() && d.Pack === r.Pack
      && d.State !== "failed" && d.State !== "cancelled")
  }

  async function run(e: React.FormEvent) {
    e.preventDefault()
    if (q.trim().length < 2) return
    setLoading(true); setError("")
    try {
      const res = await api<{ Results: SearchResult[] }>("GET", `/api/search?q=${encodeURIComponent(q.trim())}`)
      setResults(res.Results); setSearched(q.trim()); setShown(PAGE)
    } catch (err) {
      if (err instanceof Unauthorized) location.reload()
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  // Name lets the server look up a poster before the bot even answers.
  const queue = (network: string, r: SearchResult) => act(
    api("POST", "/api/downloads", { Network: network, Channel: r.Channel, Lines: `/msg ${r.Bot} xdcc send #${r.Pack}`, Name: r.Name }),
    `Queued ${r.Name}`)

  async function get(r: SearchResult) {
    const net = netFor(r)
    if (net) {
      if (await queue(net.Name, r)) setPicked(null)
      return
    }
    // Unknown server: add it first (xdcc.eu doesn't say the port; TLS on 6697 is the usual), then queue.
    setPicked(null)
    setPending({ r, net: prefilled(s, { host: r.Host, port: 6697, tls: true, channel: r.Channel, key: "" }) })
  }

  const list = (results ?? [])
    .filter(r => !mine || netFor(r))
    .sort((a, b) => sort === "gets" ? b.Gets - a.Gets : sort === "size" ? b.Bytes - a.Bytes : a.Name.localeCompare(b.Name))

  return (
    <>
      <ScreenHeader title="Search" />
      <div className="px-4 lg:px-6">
        <form onSubmit={run} className="flex gap-2">
          <div className="relative flex-1">
            <SearchIcon className="absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" value={q} onChange={e => setQ(e.target.value)} placeholder="File name, e.g. linux magazine"
              aria-label="Search packs" className="pl-9 pr-9 [&::-webkit-search-cancel-button]:appearance-none" autoCapitalize="off" enterKeyHint="search" />
            {q && (
              <Button type="button" variant="ghost" size="icon-sm" aria-label="Clear search" className="absolute top-1/2 right-1 -translate-y-1/2 text-muted-foreground"
                onClick={e => { setQ(""); (e.currentTarget.previousElementSibling as HTMLInputElement).focus() }}><X /></Button>
            )}
          </div>
          <Button type="submit" disabled={loading || q.trim().length < 2}>
            {loading ? <Loader2 className="animate-spin" /> : <SearchIcon />}<span className="max-sm:sr-only">Search</span>
          </Button>
        </form>

        {results && results.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="text-muted-foreground">
              {list.length === results.length ? `${results.length} packs` : `${list.length} of ${results.length} packs`}
            </span>
            <label className="flex items-center gap-2"><Switch checked={mine} onCheckedChange={setMine} />Only my networks</label>
            <Select value={sort} onValueChange={v => setSort(v as Sort)}>
              <SelectTrigger size="sm" className="ml-auto" aria-label="Sort"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="gets">Most downloaded</SelectItem>
                <SelectItem value="size">Largest</SelectItem>
                <SelectItem value="name">Name</SelectItem>
              </SelectContent>
            </Select>
          </div>
        )}
        {results?.length === 1000 && (
          <p className="mt-2 text-xs text-muted-foreground">xdcc.eu stops at 1000 matches. Add words to narrow it down.</p>
        )}

        {error && <p className="mt-6 text-sm text-destructive">{error}</p>}

        {!results && !error && (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
            <SearchIcon className="size-6" />
            Find files offered by XDCC bots on any network, via xdcc.eu.
          </div>
        )}
        {results && !list.length && (
          <div className="flex flex-col items-center gap-2 py-16 text-center text-sm text-muted-foreground">
            <SearchX className="size-6" />
            {results.length ? "None of these are on your networks. Turn off Only my networks." : `Nothing found for "${searched}".`}
          </div>
        )}

        <ul className="mt-2 divide-y lg:-mx-3">
          {list.slice(0, shown).map(r => {
            const net = netFor(r)
            return (
              <li key={`${r.Host} ${r.Bot} ${r.Pack}`}>
                <button onClick={() => setPicked(r)} className="flex w-full items-center gap-3 py-3 text-left lg:rounded-lg lg:px-3 lg:hover:bg-muted/50">
                  <span className="min-w-0 flex-1 text-sm font-medium break-all">{r.Name}</span>
                  <span className="flex shrink-0 flex-col items-end gap-0.5 text-xs text-muted-foreground">
                    <span className="tabular-nums">{r.Size}</span>
                    {already(r) ? <span className="flex items-center gap-1"><Check className="size-3.5" />Queued</span>
                      : net && <NetState n={net} />}
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
        {list.length > shown && (
          <div className="flex justify-center py-4">
            <Button variant="outline" onClick={() => setShown(n => n + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</Button>
          </div>
        )}
      </div>

      <Sheet open={!!picked} onOpenChange={o => !o && setPicked(null)}>
        {picked && <PackDetails r={picked} net={netFor(picked)} queued={already(picked)} onGet={() => get(picked)} />}
      </Sheet>

      <NetworkForm s={s} network={pending?.net ?? null} onClose={() => setPending(null)}
        onSaved={n => { if (pending) queue(n.Name, pending.r) }}
        purpose={pending ? `${pending.r.Name} is on ${pending.r.Network}, which isn't added yet. Add it with your nick and PackRate queues the pack once connected.` : undefined} />
    </>
  )
}

/** A known network's name with a dot: green when connected. */
function NetState({ n }: { n: Network }) {
  return (
    <span className="flex items-center gap-1.5" title={n.Connected ? "Connected" : "Not connected"}>
      <span className={cn("size-1.5 rounded-full", n.Connected ? "bg-emerald-500" : "bg-muted-foreground/50")} />{n.Name}
    </span>
  )
}

/** Everything else about a pack, shown before getting it. */
function PackDetails({ r, net, queued, onGet }: { r: SearchResult; net?: Network; queued: boolean; onGet: () => void }) {
  const rows: [string, React.ReactNode][] = [
    ["Size", r.Size],
    ["Bot", `${r.Bot}, pack #${r.Pack}`],
    ["Network", net ? <NetState n={net} /> : `${r.Network} (not added yet)`],
    ["Server", r.Host],
    ["Channel", r.Channel],
    ["Downloaded", `${r.Gets} time${r.Gets === 1 ? "" : "s"}`],
  ]
  return (
    <>
      <DrawerHeader>
        <DrawerTitle className="leading-snug break-all">{r.Name}</DrawerTitle>
        <DrawerDescription>
          {net ? `PackRate joins ${r.Channel} on ${net.Name} and asks ${r.Bot} for it${net.Connected ? "" : `, once ${net.Name} is connected`}.`
            : `${r.Network} isn't one of your networks yet. Getting the pack adds the network first.`}
        </DrawerDescription>
      </DrawerHeader>
      <dl className="mx-4 divide-y rounded-lg border text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex gap-3 px-3 py-2">
            <dt className="w-24 shrink-0 text-muted-foreground">{k}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{v}</dd>
          </div>
        ))}
      </dl>
      <DrawerFooter>
        {queued ? <Button size="lg" disabled><Check />Already queued</Button>
          : <Button size="lg" onClick={onGet}>{net ? <><DownloadIcon />Get this pack</> : <><Plus />Add {r.Network} and get it</>}</Button>}
      </DrawerFooter>
    </>
  )
}
