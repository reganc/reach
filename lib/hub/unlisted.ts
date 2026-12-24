import path from "node:path"
import yaml from "js-yaml"
import { endpointOf } from "./fleet"

/**
 * Finds apps that are running under ~/apps but that fleet.yaml doesn't mention.
 * Pure, so it can be tested without docker; `discover.ts` gathers the inputs.
 */
export type Container = { name: string; image: string; service: string; dir: string; ports: number[] }
export type Candidate = { name: string; urls: string[] } // urls in the order to try
export type UnlistedApp = { name: string; url: string; entry: string }

export const PS_FORMAT = [
  "{{.Names}}",
  "{{.Image}}",
  '{{.Label "com.docker.compose.service"}}',
  '{{.Label "com.docker.compose.project.working_dir"}}',
  "{{.Ports}}",
].join("|")

/**
 * Never probed. A request to a honeypot is recorded as an attack, and the rest
 * don't speak HTTP or have no page for people.
 */
const NOT_AN_APP =
  /cowrie|opencanary|honeypot|dionaea|postgres|pgvector|timescale|mysql|mariadb|mongo|redis|valkey|memcached|rabbitmq|kafka|qdrant|minio|loki|searxng|ollama/i
const PAGE_SERVICE = /ui|web|front|dashboard|portal|studio|grafana/i
const INFRA_DIRS = new Set(["docker", "infrastructure", "infra", "deploy", "deployment", "compose"])

/** Host ports this box can open over loopback. Below 1024 are system services, not apps. */
export function hostPorts(ports: string): number[] {
  const found = [...ports.matchAll(/(0\.0\.0\.0|127\.0\.0\.1|\[::\]|\[::1\]):(\d+)->\d+\/tcp/g)]
    .map((m) => Number(m[2]))
    .filter((p) => p >= 1024)
  return [...new Set(found)]
}

export function parseContainers(stdout: string): Container[] {
  return stdout
    .split("\n")
    .map((line) => line.split("|"))
    .filter((f) => f.length === 5)
    .map(([name, image, service, dir, ports]) => ({ name, image, service, dir, ports: hostPorts(ports) }))
}

/** "LEDGER" for ~/apps/Group/LEDGER, "loop" for ~/apps/loop/infrastructure/docker. */
export function appNameFor(dir: string, base: string): string | null {
  const relative = path.relative(base, dir)
  if (!dir || !relative || relative.startsWith("..") || path.isAbsolute(relative)) return null
  const parts = relative.split(path.sep)
  return parts.filter((p, i) => i === 0 || !INFRA_DIRS.has(p)).at(-1) ?? null
}

export function slugFor(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40)
}

type Known = {
  base: string
  covered: ReadonlySet<string> // endpoints (host:port) already on a list
  ignored: readonly string[] // ids from fleet.yaml's `ignore`
}

/** One candidate per app folder, unless any of its ports is already listed. */
export function candidatesFrom(containers: readonly Container[], known: Known): Candidate[] {
  const names = [...new Set(containers.map((c) => appNameFor(c.dir, known.base)))]
    .filter((n): n is string => n !== null)
    .sort((a, b) => a.localeCompare(b))

  return names.flatMap((name) => {
    if (known.ignored.includes(slugFor(name))) return []
    const own = containers.filter((c) => appNameFor(c.dir, known.base) === name)
    if (own.some((c) => c.ports.some((p) => known.covered.has(`localhost:${p}`)))) return []

    const ports = own
      .filter((c) => !NOT_AN_APP.test(`${c.name} ${c.image} ${c.service}`))
      .flatMap((c) => c.ports.map((port) => ({ port, page: PAGE_SERVICE.test(c.service) })))
      .sort((a, b) => Number(b.page) - Number(a.page) || a.port - b.port)
    return ports.length ? [{ name, urls: ports.map((p) => `http://localhost:${p.port}/`) }] : []
  })
}

export function pickUi(candidate: Candidate, servesPage: ReadonlyMap<string, boolean>): string | null {
  return candidate.urls.find((u) => servesPage.get(u)) ?? null
}

/**
 * A line to paste under `links:` in fleet.yaml. Private by default: listing an
 * app shouldn't publish it by accident. JSON-style quoting is valid YAML.
 */
export function fleetEntry(name: string, url: string): string {
  const entry = { id: slugFor(name), title: name, ui: url, privacy: "private" }
  return `  - ${yaml.dump(entry, { flowLevel: 0, lineWidth: -1 }).trim()}`
}

export function coveredEndpoints(urls: readonly string[]): Set<string> {
  return new Set(urls.map(endpointOf).filter((e): e is string => e !== null))
}
