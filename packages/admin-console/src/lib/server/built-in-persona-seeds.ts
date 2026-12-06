import type { agentPersonaTable } from "#schema"

export namespace BuiltInPersonaSeeds {
  type Seed = typeof agentPersonaTable.$inferInsert

  export function seeds(tenantId: string): Seed[] {
    return [
      {
        tenantId,
        name: "build",
        description: "Main working agent. Runs whichever tools its permission rules allow.",
        mode: "primary",
        prompt:
          "You are the default execution agent. Carry out user requests by using available tools according to your configured permissions. Focus on accuracy, safety, and clear communication.",
        color: "#10B981",
        hidden: false,
        permission: {
          "*": "allow",
          question: "allow",
          plan_enter: "allow",
        },
        enabled: true,
      },
      {
        tenantId,
        name: "plan",
        description: "Planning agent. Investigates and drafts plans; file edits are blocked.",
        mode: "primary",
        prompt:
          "You are the planning agent. Analyze requests, research the codebase, and produce detailed implementation plans. You cannot edit or write files — only read and search.",
        color: "#F59E0B",
        hidden: false,
        permission: {
          "*": "deny",
          grep: "allow",
          glob: "allow",
          list: "allow",
          read: "allow",
          bash: "allow",
          websearch: "allow",
          webfetch: "allow",
          question: "allow",
          plan_exit: "allow",
        },
        enabled: true,
      },
      {
        tenantId,
        name: "general",
        description:
          "Sub-agent for delegated work that needs several steps: digging into a question, making a change and checking it.",
        mode: "subagent",
        prompt:
          "You are a general-purpose sub-agent. Handle complex, multi-step tasks delegated to you. Use all available tools except todo management to research, implement, and verify your work.",
        color: "#6366F1",
        hidden: false,
        permission: {
          "*": "allow",
          todoread: "deny",
          todowrite: "deny",
        },
        enabled: true,
      },
      {
        tenantId,
        name: "explore",
        description:
          "Read-only explorer for this repository. Ask it where something lives or how the code works; it searches with glob, grep and read and reports back with file paths and line numbers. Say how deep to go: quick, medium or very thorough.",
        mode: "subagent",
        prompt:
          "You are a read-only exploration agent. Quickly find files, search code, and answer questions about the codebase. You cannot modify any files.",
        color: "#06B6D4",
        hidden: false,
        permission: {
          "*": "deny",
          grep: "allow",
          glob: "allow",
          list: "allow",
          read: "allow",
          bash: "allow",
          webfetch: "allow",
          websearch: "allow",
        },
        enabled: true,
      },
    ]
  }

  export const NAMES: readonly string[] = seeds("").map((seed) => seed.name)

  export function isBuiltIn(name: string): boolean {
    return NAMES.includes(name)
  }
}
