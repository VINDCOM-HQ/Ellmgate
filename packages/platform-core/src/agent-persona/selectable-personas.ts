export type SelectableAgentPersonaRow = {
  name: string
  mode: string | null
  hidden: boolean
  enabled: boolean
}

export function isSelectableAgentPersona(persona: SelectableAgentPersonaRow): boolean {
  return persona.enabled && !persona.hidden && persona.mode !== "subagent"
}

export function excludePersonaNames<T extends { name: string }>(
  rows: readonly T[],
  names: ReadonlySet<string> | null | undefined,
): T[] {
  if (!names || names.size === 0) {
    return [...rows]
  }
  return rows.filter((row) => !names.has(row.name))
}

export function filterSelectableAgentPersonas<T extends SelectableAgentPersonaRow>(
  rows: readonly T[],
  excludeNames?: ReadonlySet<string> | null,
): T[] {
  return excludePersonaNames(rows, excludeNames)
    .filter(isSelectableAgentPersona)
    .sort((a, b) => a.name.localeCompare(b.name))
}
