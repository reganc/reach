import "server-only"
import { runCommand } from "@/lib/console/exec"
import { APPS_BASE_PATH } from "@/lib/console/types"
import { loadIgnored } from "./fleet"
import {
  candidatesFrom, coveredEndpoints, fleetEntry, parseContainers, pickUi, PS_FORMAT, type UnlistedApp,
} from "./unlisted"

/**
 * Running apps under ~/apps that have a web page but aren't in fleet.yaml.
 * For admins only: the list says what runs on this box.
 */
const PROBE_TIMEOUT_MS = 2500
const PAGE_TTL_MS = 10 * 60_000

// On globalThis because Next bundles the page and the startup hook separately.
const g = globalThis as typeof globalThis & { __reachPages?: Map<string, { at: number; page: boolean }> }
const pages = (g.__reachPages ??= new Map())

async function servesPage(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, {
      redirect: "manual",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      cache: "no-store",
    })
    await res.body?.cancel()
    if (res.status >= 300 && res.status < 400) return true // usually to a login page
    return res.ok && (res.headers.get("content-type") ?? "").includes("text/html")
  } catch {
    return false
  }
}

async function checkPages(urls: string[]): Promise<Map<string, boolean>> {
  const checked = await Promise.all(
    urls.map(async (url): Promise<[string, boolean]> => {
      const hit = pages.get(url)
      if (hit && Date.now() - hit.at < PAGE_TTL_MS) return [url, hit.page]
      const page = await servesPage(url)
      // Only a yes is kept: an app that is still starting should appear on the next load.
      if (page) pages.set(url, { at: Date.now(), page })
      return [url, page]
    }),
  )
  return new Map(checked)
}

/** `knownUrls`: every address already on the launcher or in fleet.yaml. */
export async function findUnlisted(knownUrls: string[]): Promise<UnlistedApp[]> {
  const [ps, ignored] = await Promise.all([
    runCommand("docker", ["ps", "--format", PS_FORMAT], { timeoutMs: 10_000 }),
    loadIgnored(),
  ])
  if (ps.code !== 0) {
    console.warn("reach: docker couldn't be asked for unlisted apps")
    return []
  }
  const candidates = candidatesFrom(parseContainers(ps.stdout), {
    base: APPS_BASE_PATH,
    covered: coveredEndpoints(knownUrls),
    ignored,
  })
  const alive = await checkPages(candidates.flatMap((c) => c.urls))
  return candidates.flatMap((c) => {
    const url = pickUi(c, alive)
    return url ? [{ name: c.name, url, entry: fleetEntry(c.name, url) }] : []
  })
}
