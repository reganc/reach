import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { appNameFor, candidatesFrom, fleetEntry, hostPorts, parseContainers, pickUi } from "../lib/hub/unlisted"
import { buildCard } from "../lib/hub/card"
import { parseFleet, parseIgnored, parsePrivateFleet } from "../lib/hub/fleet"
import { mergeLauncher } from "../lib/hub/launcher"
import { findProjectDirs, owningProject } from "../lib/projects/layout"

const FLEET = `
apps:
  - {id: ledger, title: LEDGER, ui: "http://127.0.0.1:8777", privacy: private}
  - {id: mentat, title: Mentat, ui: "http://localhost:8401", privacy: home}
links:
  - {id: diary, title: Diary, ui: "http://localhost:7000", privacy: private}
ignore: [errors, 5]
`

test("private apps are parsed only by the private parser, links included", () => {
  assert.deepEqual(parseFleet(FLEET).map((t) => t.id), ["mentat"])
  assert.deepEqual(parsePrivateFleet(FLEET).map((t) => t.id), ["ledger", "diary"])
  assert.deepEqual(parsePrivateFleet("apps: ["), [])
  assert.deepEqual(parseIgnored(FLEET), ["errors"])
})

test("a stored entry for a private app doesn't put it back on the launcher", () => {
  const at = new Date(0)
  const stored = [{ id: "x", name: "Ledger", url: "http://localhost:8777/", description: null, icon: "T", color: "#000000", createdAt: at, updatedAt: at }]
  assert.deepEqual(mergeLauncher(parseFleet(FLEET), stored, parsePrivateFleet(FLEET)).more, [])
})

test("host ports: reachable tcp ports only, once each", () => {
  assert.deepEqual(hostPorts("0.0.0.0:8777->8777/tcp, [::]:8777->8777/tcp"), [8777])
  assert.deepEqual(hostPorts("127.0.0.1:9000->9000/tcp, 172.17.0.1:9009->9000/tcp, 443/udp"), [9000])
  assert.deepEqual(hostPorts("0.0.0.0:53->53/udp, 6379/tcp"), [])
  assert.deepEqual(hostPorts("0.0.0.0:22->2222/tcp"), []) // privileged ports aren't app UIs
})

test("app names come from the folder, without infrastructure subfolders", () => {
  assert.equal(appNameFor("/a/apps/Group/LEDGER", "/a/apps"), "LEDGER")
  assert.equal(appNameFor("/a/apps/loop/infrastructure/docker", "/a/apps"), "loop")
  assert.equal(appNameFor("/a/other/x", "/a/apps"), null)
  assert.equal(appNameFor("/a/apps-old/x", "/a/apps"), null)
})

const PS = [
  "ledger-api|ledger:local|ledger-api|/a/apps/Group/LEDGER|0.0.0.0:8777->8777/tcp",
  "mentat-web|m|web|/a/apps/mentat|0.0.0.0:8401->3000/tcp",
  "mentat-flower|m|flower|/a/apps/mentat|0.0.0.0:8403->8403/tcp",
  "beacon-api|a|api|/a/apps/beacon|0.0.0.0:4100->8100/tcp",
  "beacon-frontend|a|frontend|/a/apps/beacon|0.0.0.0:4101->3000/tcp",
  "trap-1|trap-opencanary|opencanary|/a/apps/trap|0.0.0.0:8888->8888/tcp",
  "errors-web|g|web|/a/apps/errors|0.0.0.0:8020->8080/tcp",
  "db|postgres:16|db|/a/apps/data|127.0.0.1:5433->5432/tcp",
  "loose|x|||0.0.0.0:8765->8765/tcp",
].join("\n")

test("candidates: listed apps, ignored apps, databases and decoys are never probed", () => {
  const found = candidatesFrom(parseContainers(PS), {
    base: "/a/apps", covered: new Set(["localhost:8777", "localhost:8401"]), ignored: ["errors"],
  })
  assert.deepEqual(found.map((c) => c.name), ["beacon"])
  // the page people open is tried before the API
  assert.deepEqual(found[0].urls, ["http://localhost:4101/", "http://localhost:4100/"])
})

test("pickUi takes the first url that serves a page", () => {
  const c = { name: "beacon", urls: ["a", "b"] }
  assert.equal(pickUi(c, new Map([["a", false], ["b", true]])), "b")
  assert.equal(pickUi(c, new Map()), null)
})

test("the suggested fleet.yaml entry is private and parses back", () => {
  const entry = fleetEntry("My App_2", "http://localhost:4101/")
  const doc = `links:\n${entry}\n`
  assert.deepEqual(parseFleet(doc), [])
  assert.equal(parsePrivateFleet(doc)[0].id, "my-app-2")
  assert.equal(parsePrivateFleet(doc)[0].title, "My App_2")
})

test("card: unlisted apps are counted, never named", () => {
  const card = buildCard({ diskPercent: 1, memoryPercent: 1, gpu: null, containers: [], deadLinks: [], unlistedCount: 2 })
  assert.equal(card.items[0].title, "2 running apps aren't in fleet.yaml")
  assert.equal(card.status, "ok")
})

test("projects: a folder that only groups projects is replaced by them", async (t) => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "reach-layout-"))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  for (const d of ["Group/LEDGER/.git", "Group/allocator/.git", "Group/backups", "solo/.git", "solo/web", "docs-only", "mono/api", "models", ".hidden"])
    await fs.mkdir(path.join(base, d), { recursive: true })
  await fs.writeFile(path.join(base, "mono/package.json"), "{}")
  await fs.writeFile(path.join(base, "mono/api/pyproject.toml"), "")
  await fs.writeFile(path.join(base, "solo/web/package.json"), "{}")
  const dirs = await findProjectDirs(base)
  assert.deepEqual(dirs.map((d) => d.slug).sort(), ["Group.LEDGER", "Group.allocator", "docs-only", "mono", "solo"])
  assert.equal(dirs.find((d) => d.slug === "Group.LEDGER")?.name, "Group/LEDGER")
})

test("containers belong to the deepest project that holds their folder", () => {
  const projects = [{ slug: "loop", path: "/a/loop" }, { slug: "Group.LEDGER", path: "/a/Group/LEDGER" }]
  assert.equal(owningProject("/a/loop/infrastructure/docker", projects), "loop")
  assert.equal(owningProject("/a/Group/LEDGER", projects), "Group.LEDGER")
  assert.equal(owningProject("/a/loop2", projects), null)
})
