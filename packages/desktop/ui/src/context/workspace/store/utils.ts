import { type ProviderInfo, type Timestamp, type Workspace, compareTimestamps } from "@ellmgate-ai/sdk"

export function compareIds(left: string, right: string) {
  if (left === right) return 0
  return left < right ? -1 : 1
}

export function byId<T extends { id: string }>(left: T, right: T) {
  return compareIds(left.id, right.id)
}

export function byOrder<T extends { id: string; order: number }>(left: T, right: T) {
  return left.order - right.order || compareIds(left.id, right.id)
}

export function newestFirst<T extends { id: string; createdAt: Timestamp }>(left: T, right: T) {
  return compareTimestamps(right.createdAt, left.createdAt) || compareIds(right.id, left.id)
}

export function withoutDeprecatedModels(input: readonly ProviderInfo[]): ProviderInfo[] {
  return input.map((provider) => ({
    ...provider,
    models: provider.models.filter((model) => model.status !== "deprecated"),
  }))
}

export function stripProjectIconUrls(project: Workspace): Workspace {
  const icon = project.icon
  if (!icon?.url && !icon?.override) return project
  return { ...project, icon: { ...icon, url: undefined, override: undefined } }
}
