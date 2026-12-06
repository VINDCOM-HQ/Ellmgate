import { connectEngine } from "@ellmgate-ai/sdk"
import { primaryModifier, resolveEndpoints } from "./endpoints"

export { workspaceRoute, workspaceSlug, sessionRoute } from "./routes"

const endpoints = resolveEndpoints(process.env)

export const engineUrl = endpoints.engineUrl
export const browserEngineUrl = endpoints.browserEngineUrl
export const browserEngineLabel = endpoints.browserEngineLabel

export const shortcutModifier = primaryModifier(process.platform)

export type EngineClient = ReturnType<typeof engineClient>

const authorization = process.env.ELLMGATE_E2E_ENGINE_AUTHORIZATION

export function engineClient(workspace?: string) {
  const headers = authorization ? { Authorization: authorization } : undefined
  return connectEngine({ baseUrl: engineUrl, workspace, headers, throwOnError: true })
}

export async function reportedWorktree(): Promise<string> {
  const response = await engineClient().getWorkspacePaths()
  const worktree = response.data?.data.worktreePath
  if (!worktree) throw new Error(`The engine at ${engineUrl} did not report a worktree`)
  return worktree
}
