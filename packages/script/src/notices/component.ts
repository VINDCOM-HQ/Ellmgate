export type Ecosystem = "crate" | "npm"

export type Component = {
  readonly ecosystem: Ecosystem
  readonly name: string
  readonly version: string
  readonly licence: string
  readonly repository: string
  readonly dir: string
  readonly licenceFile: string
}

export function componentKey(component: Pick<Component, "ecosystem" | "name" | "version">): string {
  return `${component.ecosystem}:${component.name}@${component.version}`
}

export function compareComponents(a: Component, b: Component): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  if (a.version !== b.version) return a.version < b.version ? -1 : 1
  return a.ecosystem < b.ecosystem ? -1 : a.ecosystem > b.ecosystem ? 1 : 0
}

export function uniqueComponents(components: readonly Component[]): Component[] {
  const byKey = new Map(components.map((component) => [componentKey(component), component] as const))
  return [...byKey.values()].sort(compareComponents)
}
