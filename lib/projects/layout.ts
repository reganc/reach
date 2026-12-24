import fs from "node:fs/promises"
import path from "node:path"

/**
 * Which directories under ~/apps are projects. Usually each top-level folder is
 * one, but some only group others (`Group/` holds LEDGER, trading-api, …). Such
 * a folder is replaced by the projects inside it.
 */
export type ProjectDir = {
  slug: string // stable key, safe in a URL segment: "LEDGER" or "Group.LEDGER"
  name: string // "Group/LEDGER"
  path: string
}

// Top-level directories under ~/apps that are not projects.
const SKIP_DIRS = new Set(["node_modules", "models"])

// Any of these makes a folder a project in its own right.
const PROJECT_MARKERS = new Set([
  ".git",
  "package.json",
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
  "Pipfile",
  "Cargo.toml",
  "go.mod",
  "composer.json",
  "Package.swift",
  "pom.xml",
  "build.gradle",
  "build.gradle.kts",
  "Dockerfile",
  "docker-compose.yml",
  "docker-compose.yaml",
  "compose.yml",
  "compose.yaml",
])

async function subdirs(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  return entries
    .filter((e) => e.isDirectory() && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name))
    .map((e) => e.name)
}

async function isProject(dir: string): Promise<boolean> {
  const names = await fs.readdir(dir).catch(() => [] as string[])
  return names.some((n) => PROJECT_MARKERS.has(n))
}

export async function findProjectDirs(basePath: string): Promise<ProjectDir[]> {
  const nested = await Promise.all(
    (await subdirs(basePath)).map(async (top): Promise<ProjectDir[]> => {
      const dir = path.join(basePath, top)
      const self = { slug: top, name: top, path: dir }
      if (await isProject(dir)) return [self]

      const children = await subdirs(dir)
      const flags = await Promise.all(children.map((c) => isProject(path.join(dir, c))))
      const inner = children
        .filter((_, i) => flags[i])
        .map((c) => ({ slug: `${top}.${c}`, name: `${top}/${c}`, path: path.join(dir, c) }))
      return inner.length > 0 ? inner : [self]
    }),
  )
  return nested.flat()
}

/** Slug of the deepest project whose folder is, or contains, `dir`. */
export function owningProject(
  dir: string,
  projects: readonly { slug: string; path: string }[],
): string | null {
  const resolved = path.resolve(dir)
  const owners = projects.filter((p) => resolved === p.path || resolved.startsWith(p.path + path.sep))
  if (owners.length === 0) return null
  return owners.reduce((a, b) => (b.path.length > a.path.length ? b : a)).slug
}
