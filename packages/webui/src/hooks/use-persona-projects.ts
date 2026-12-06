import { createEffect, createMemo, createSignal } from "solid-js"

export type PersonaProject = {
  id: string
  name: string
  createdAt: number
}

function newId(): string {
  try {
    return `p_${crypto.randomUUID()}`
  } catch {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    let hex = ""
    for (const b of bytes) hex += b.toString(16).padStart(2, "0")
    return `p_${hex}`
  }
}

function clampName(raw: string): string {
  const t = raw.trim()
  if (t.length === 0) return ""
  return t.length > 120 ? `${t.slice(0, 119)}…` : t
}

export function usePersonaProjects(storageScope: () => string, agentName: () => string | null) {
  const [list, setList] = createSignal<PersonaProject[]>([])

  const storageKey = createMemo(() => {
    const scope = storageScope().trim() || "local"
    const agent = agentName() ?? "__none__"
    return `ellmgate:webui:persona-projects:v1:${scope}:${agent}`
  })

  createEffect(() => {
    const k = storageKey()
    try {
      const raw = localStorage.getItem(k)
      if (!raw) {
        setList([])
        return
      }
      const parsed = JSON.parse(raw) as unknown
      if (!Array.isArray(parsed)) {
        setList([])
        return
      }
      const next: PersonaProject[] = []
      for (const row of parsed) {
        if (
          row &&
          typeof row === "object" &&
          typeof (row as PersonaProject).id === "string" &&
          typeof (row as PersonaProject).name === "string" &&
          typeof (row as PersonaProject).createdAt === "number"
        ) {
          next.push({
            id: (row as PersonaProject).id,
            name: (row as PersonaProject).name,
            createdAt: (row as PersonaProject).createdAt,
          })
        }
      }
      setList(next)
    } catch {
      setList([])
    }
  })

  function persist(next: PersonaProject[]) {
    const k = storageKey()
    try {
      localStorage.setItem(k, JSON.stringify(next))
    } catch {}
    setList(next)
  }

  function addProject(rawName: string) {
    const name = clampName(rawName)
    if (!name) return
    const row: PersonaProject = { id: newId(), name, createdAt: Date.now() }
    persist([row, ...list()])
  }

  function removeProject(id: string) {
    persist(list().filter((p) => p.id !== id))
  }

  return {
    projects: list,
    addProject,
    removeProject,
  }
}
