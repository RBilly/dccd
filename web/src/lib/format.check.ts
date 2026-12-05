// Self-check for the irc:// parser: npm run check
import { parseIrcUrl as p } from "./format.ts"
import assert from "node:assert"
assert.deepEqual(p("irc://irc.abandoned-irc.net/zombie-warez"), { host: "irc.abandoned-irc.net", port: 6667, tls: false, channel: "#zombie-warez", key: "" })
assert.deepEqual(p("ircs://Irc.X.net:7000/%23a%20b?k"), { host: "irc.x.net", port: 7000, tls: true, channel: "#a b", key: "k" })
assert.deepEqual(p("irc://h:+6697/#c,needkey"), { host: "h", port: 6697, tls: true, channel: "#c", key: "" })
assert.equal(p("irc://h/bob,isnick")?.channel, "")
assert.equal(p("irc://h")?.channel, "")
assert.equal(p("http://h/c"), null)
console.log("ok")
import { parsePacks } from "./format.ts"
assert.deepEqual(parsePacks("12"), [12])
assert.deepEqual(parsePacks("#12, 15 20-22"), [12, 15, 20, 21, 22])
assert.equal(parsePacks("12 abc"), null)
assert.equal(parsePacks("5-1"), null)
assert.equal(parsePacks("1-500"), null)
assert.equal(parsePacks(""), null)
console.log("packs ok")
