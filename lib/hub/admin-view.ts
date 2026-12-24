import "server-only"
import { headers } from "next/headers"
import { auth } from "@/auth"
import { hasAllowedTailnetIdentity } from "@/lib/auth/tailnet"

/**
 * Whether this request may see private and unlisted apps: an ADMIN arriving
 * over trusted or LAN ingress, the same test as the admin surface. Never true
 * through the public address, whoever is signed in.
 */
export async function maySeePrivateApps(): Promise<boolean> {
  const [session, h] = await Promise.all([auth(), headers()])
  const role = (session?.user as { role?: string } | undefined)?.role
  return role === "ADMIN" && hasAllowedTailnetIdentity(h)
}
