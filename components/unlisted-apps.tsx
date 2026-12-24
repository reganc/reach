"use client"

import { useState } from "react"
import { Check, Copy, ExternalLink } from "lucide-react"
import { copyText } from "@/lib/terminal/clipboard"

export interface UnlistedItem {
  name: string
  url: string
  entry: string
}

/** Running apps fleet.yaml doesn't mention, each with the line that would list it. */
export default function UnlistedApps({ items }: { items: UnlistedItem[] }) {
  const [result, setResult] = useState<{ name: string; ok: boolean } | null>(null)

  async function copy(item: UnlistedItem) {
    setResult({ name: item.name, ok: await copyText(item.entry) })
  }

  return (
    <section className="space-y-3 px-6 pb-6">
      <div className="space-y-1">
        <h2 className="text-xs font-medium text-muted-foreground">
          Not in fleet.yaml <span className="font-normal">· running now, only admins see this</span>
        </h2>
        <p className="text-xs text-muted-foreground">
          Paste an entry under <code className="font-mono">links:</code> to list the app. It starts private; remove{" "}
          <code className="font-mono">privacy</code> to show it to everyone. To hide one here, add its id to{" "}
          <code className="font-mono">ignore: []</code>.
        </p>
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {items.map((item) => {
          const state = result?.name === item.name ? result : null
          return (
            <li key={item.name} className="px-4 py-2.5">
              <div className="flex items-center gap-3">
                <a
                  href={item.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex min-w-0 flex-1 items-center gap-2 text-sm font-medium"
                >
                  <span className="truncate">{item.name}</span>
                  <span className="truncate text-xs font-normal text-muted-foreground">{new URL(item.url).host}</span>
                  <ExternalLink className="h-3 w-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
                </a>
                <button
                  onClick={() => void copy(item)}
                  className="flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  aria-label={`Copy the fleet.yaml entry for ${item.name}`}
                >
                  {state?.ok ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {state?.ok ? "Copied" : "Copy entry"}
                </button>
              </div>
              {state && !state.ok && (
                <pre className="mt-2 select-all overflow-x-auto rounded-md bg-muted p-2 font-mono text-xs">{item.entry}</pre>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
