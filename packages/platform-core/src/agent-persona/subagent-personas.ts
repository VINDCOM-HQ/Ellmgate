export type SubagentPersonaRow = {
  name: string
  mode: string
  description?: string | null
  specialty?: string | null
  enabled: boolean
  hidden: boolean
}

export function isPrimaryFacingPersonaMode(mode: string): boolean {
  return mode === "primary" || mode === "all"
}

export function filterSubagentPersonas(rows: readonly SubagentPersonaRow[]): SubagentPersonaRow[] {
  return rows.filter((p) => p.enabled && !p.hidden && p.mode !== "primary").sort((a, b) => a.name.localeCompare(b.name))
}
