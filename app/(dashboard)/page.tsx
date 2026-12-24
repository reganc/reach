import { Suspense } from "react"
import { headers } from "next/headers"
import { prisma } from "@/lib/db"
import AppGrid from "@/components/app-grid"
import UnlistedApps from "@/components/unlisted-apps"
import { resolveAppUrl, viewerOriginFrom, type ViewerOrigin } from "@/lib/apps/viewer-url"
import { maySeePrivateApps } from "@/lib/hub/admin-view"
import { findUnlisted } from "@/lib/hub/discover"
import { loadFleet, loadPrivateFleet } from "@/lib/hub/fleet"
import { mergeLauncher, statusFor, tilesToApps } from "@/lib/hub/launcher"
import { probeLinks } from "@/lib/hub/probe"
import { hubLevels } from "@/lib/hub/status"
import type { App } from "@/lib/types"

/** Streamed in after the grid: it asks docker and opens each app it finds. */
async function Unlisted({ known, origin }: { known: string[]; origin: ViewerOrigin }) {
  const found = await findUnlisted(known)
  if (found.length === 0) return null
  return <UnlistedApps items={found.map((a) => ({ ...a, url: resolveAppUrl(a.url, origin) }))} />
}

export default async function DashboardPage() {
  const [tiles, hidden, admin, stored] = await Promise.all([
    loadFleet(),
    loadPrivateFleet(),
    maySeePrivateApps(),
    prisma.app.findMany({ orderBy: { createdAt: "asc" } }) as Promise<App[]>,
  ])
  const { fleet, more } = mergeLauncher(tiles, stored, hidden)
  // Everything below uses this, never `hidden`, for what is sent to the browser.
  const visiblePrivate = admin ? hidden : []
  const privateApps = tilesToApps(visiblePrivate)
  const byId = new Map([...tiles, ...visiblePrivate].map((t) => [`fleet:${t.id}`, t]))

  // Apps that report get the bot's level; everything else is just checked to open.
  const unchecked = [...[...fleet, ...privateApps].filter((a) => !byId.get(a.id)?.reports), ...more].map((a) => a.url)
  const [levels, alive] = await Promise.all([hubLevels(), probeLinks(unchecked)])

  // Cards are stored as http://localhost:<port>, which points at the visitor's
  // own machine once reach is opened from anywhere but this box. See
  // lib/apps/viewer-url.ts.
  const origin = viewerOriginFrom(await headers())
  const view = (a: App): App => ({
    ...a,
    status: statusFor(byId.get(a.id), a.url, levels, alive),
    url: resolveAppUrl(a.url, origin),
  })
  const apps = fleet.map(view)
  const extra = more.map(view)
  const priv = privateApps.map(view)
  const total = apps.length + extra.length + priv.length

  return (
    <div className="h-full">
      <div className="flex items-center justify-between px-6 h-14 border-b border-border">
        <h1 className="text-sm font-medium">Apps</h1>
        <p className="text-xs text-muted-foreground">{total} app{total !== 1 ? "s" : ""}</p>
      </div>
      <AppGrid apps={apps} privateApps={priv} more={extra} />
      {admin && (
        <Suspense fallback={null}>
          <Unlisted known={[...tiles, ...hidden, ...stored].map((a) => a.url)} origin={origin} />
        </Suspense>
      )}
    </div>
  )
}
