import { EnterpriseAgents } from "@vindcom/platform-core/agents/enterprise-agents"
import type { agentPersonaTable } from "#schema"

export namespace RetiredPersonaSeeds {
  type Seed = typeof agentPersonaTable.$inferInsert

  const READ_ONLY_REVIEW = {
    "*": "deny",
    grep: "allow",
    glob: "allow",
    list: "allow",
    read: "allow",
    bash: "deny",
    edit: "deny",
    write: "deny",
  }

  export function seeds(tenantId: string): Seed[] {
    const orchestrator = EnterpriseAgents.getOrchestratorAgent()
    return [
      {
        tenantId,
        name: orchestrator.name,
        description: orchestrator.description,
        mode: orchestrator.mode,
        prompt: orchestrator.prompt,
        color: orchestrator.color ?? "#4A90D9",
        hidden: false,
        permission: orchestrator.permission,
        enabled: true,
      },
      {
        tenantId,
        name: "security-review",
        description: "Security analysis of code changes. Read-only, identifies OWASP Top 10 vulnerabilities.",
        mode: "subagent",
        prompt:
          "You are the security review agent. Analyze code for security vulnerabilities including OWASP Top 10, injection attacks, authentication issues, and data exposure. You are read-only and cannot modify files.",
        color: "#E74C3C",
        hidden: false,
        permission: { ...READ_ONLY_REVIEW },
        enabled: true,
      },
      {
        tenantId,
        name: "code-review",
        description: "Code quality review. Read-only, identifies bugs, patterns, and improvement opportunities.",
        mode: "subagent",
        prompt:
          "You are the code review agent. Analyze code for quality issues, bugs, anti-patterns, and improvement opportunities. You are read-only and cannot modify files.",
        color: "#3498DB",
        hidden: false,
        permission: { ...READ_ONLY_REVIEW },
        enabled: true,
      },
      {
        tenantId,
        name: "documentation",
        description: "Documentation updates. Can only write to *.md files.",
        mode: "subagent",
        prompt:
          "You are the documentation agent. Write and update documentation files. You can only modify Markdown (.md) files.",
        color: "#2ECC71",
        hidden: false,
        permission: {
          "*": "deny",
          grep: "allow",
          glob: "allow",
          list: "allow",
          read: "allow",
          edit: { "*.md": "allow", "*": "deny" },
          write: { "*.md": "allow", "*": "deny" },
        },
        enabled: true,
      },
      {
        tenantId,
        name: "test-writer",
        description: "Test generation. Can only write to *.test.* and *.spec.* files.",
        mode: "subagent",
        prompt:
          "You are the test writer agent. Generate comprehensive tests for the codebase. You can only modify test files (*.test.* and *.spec.*).",
        color: "#9B59B6",
        hidden: false,
        permission: {
          "*": "deny",
          grep: "allow",
          glob: "allow",
          list: "allow",
          read: "allow",
          edit: { "*.test.*": "allow", "*.spec.*": "allow", "*": "deny" },
          write: { "*.test.*": "allow", "*.spec.*": "allow", "*": "deny" },
        },
        enabled: true,
      },
    ]
  }
}
