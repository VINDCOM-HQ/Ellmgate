import { z } from "zod"
import { holdsAny, ROLE_WRITE_PERMISSIONS } from "#lib/access-permissions.ts"
import { LICENSE_ACTIVATION_HREF } from "#lib/license-page.ts"
import { effectiveConsoleFlags } from "#lib/role-permission-catalogue.ts"

export type GettingStartedTaskDefinition = {
  id: string
  title: string
  description: string
  href: string
  required: boolean
  anyOfPermissions: readonly string[]
}

export const GETTING_STARTED_TASK_DEFINITIONS: GettingStartedTaskDefinition[] = [
  {
    id: "community-license",
    title: "Activate Community license",
    description: "Self-activate on the License page to unlock the console assistant and core admin console features.",
    href: LICENSE_ACTIVATION_HREF,
    required: true,
    anyOfPermissions: ["manage_platform"],
  },
  {
    id: "models",
    title: "Configure LLM models",
    description: "Add at least one enabled model provider so agents can call LLMs.",
    href: "/models",
    required: true,
    anyOfPermissions: ["manage_ai"],
  },
  {
    id: "personas",
    title: "Set up agent personas",
    description:
      "Keep at least one persona enabled; the built-in personas count. For the console assistant, use a persona " +
      "that is enabled, out of sub-agent mode, and on a Fixed or Routed model. " +
      "Inherit and User choice cannot run the console assistant.",
    href: "/personas",
    required: false,
    anyOfPermissions: ["manage_ai"],
  },
  {
    id: "console-assistant",
    title: "Configure console assistant",
    description:
      "On System → Console Assistant, assign an eligible persona. It must stay enabled and use a Fixed or Routed model.",
    href: "/console-assistant",
    required: false,
    anyOfPermissions: ["manage_platform"],
  },
  {
    id: "roles",
    title: "Review roles & permissions",
    description: "Choose who holds each role and confirm tool, model, and file access defaults.",
    href: "/roles",
    required: true,
    anyOfPermissions: ROLE_WRITE_PERMISSIONS,
  },
  {
    id: "policies",
    title: "Set access policies",
    description: "Add policies for fine-grained control over tools, commands, and models.",
    href: "/policies",
    required: true,
    anyOfPermissions: ["manage_security"],
  },
  {
    id: "agents",
    title: "Connect first agent",
    description: "Install an agent binary and confirm it completes at least one successful heartbeat.",
    href: "/agents",
    required: true,
    anyOfPermissions: ["manage_devices"],
  },
  {
    id: "mcp",
    title: "Add MCP servers",
    description: "Register MCP servers your agents can use for tools and integrations.",
    href: "/mcp-servers",
    required: false,
    anyOfPermissions: ["manage_ai"],
  },
]

export const gettingStartedTaskStatusSchema = z.enum(["complete", "pending"])

export const gettingStartedTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  description: z.string().min(1),
  href: z.string().min(1),
  required: z.boolean(),
  status: gettingStartedTaskStatusSchema,
})

export const gettingStartedSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  complete: z.number().int().nonnegative(),
  requiredTotal: z.number().int().nonnegative(),
  requiredComplete: z.number().int().nonnegative(),
})

export const gettingStartedUserStateSchema = z.object({
  checklistDismissed: z.boolean(),
})

export const gettingStartedResponseSchema = z.object({
  data: z.object({
    tasks: z.array(gettingStartedTaskSchema),
    summary: gettingStartedSummarySchema,
    setupComplete: z.boolean(),
    userState: gettingStartedUserStateSchema,
  }),
})

export type GettingStartedTask = z.infer<typeof gettingStartedTaskSchema>
export type GettingStartedSummary = z.infer<typeof gettingStartedSummarySchema>
export type GettingStartedUserState = z.infer<typeof gettingStartedUserStateSchema>
export type GettingStartedResponse = z.infer<typeof gettingStartedResponseSchema>

export type GettingStartedCompletionFlags = Record<string, boolean>

export function shouldPreserveCompletedAgentsTask(
  taskId: string,
  existingStatus: "pending" | "complete" | undefined,
): boolean {
  return taskId === "agents" && existingStatus === "complete"
}

export function canViewGettingStartedTask(
  task: GettingStartedTaskDefinition,
  permissionFlags: Record<string, boolean>,
): boolean {
  return holdsAny(effectiveConsoleFlags(permissionFlags), task.anyOfPermissions)
}

export function filterGettingStartedTasks(permissionFlags: Record<string, boolean>): GettingStartedTaskDefinition[] {
  return GETTING_STARTED_TASK_DEFINITIONS.filter((task) => canViewGettingStartedTask(task, permissionFlags))
}

export function buildGettingStartedPayload(
  tasks: GettingStartedTaskDefinition[],
  completion: GettingStartedCompletionFlags,
): Omit<GettingStartedResponse["data"], "userState"> {
  const resolvedTasks: GettingStartedTask[] = tasks.map((task) => ({
    id: task.id,
    title: task.title,
    description: task.description,
    href: task.href,
    required: task.required,
    status: completion[task.id] ? "complete" : "pending",
  }))

  const requiredTasks = resolvedTasks.filter((task) => task.required)
  const completeCount = resolvedTasks.filter((task) => task.status === "complete").length
  const requiredComplete = requiredTasks.filter((task) => task.status === "complete").length

  return {
    tasks: resolvedTasks,
    summary: {
      total: resolvedTasks.length,
      complete: completeCount,
      requiredTotal: requiredTasks.length,
      requiredComplete,
    },
    setupComplete: requiredComplete === requiredTasks.length,
  }
}
