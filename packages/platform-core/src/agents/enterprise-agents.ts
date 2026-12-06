import fs from "fs"
import path from "path"

export namespace EnterpriseAgents {
  function readPrompt(filename: string): string {
    return fs.readFileSync(path.join((import.meta as ImportMeta & { dir: string }).dir, filename), "utf-8")
  }

  export interface AgentConfig {
    name: string
    description: string
    mode: "primary" | "subagent" | "all"
    prompt: string
    permission: Record<string, string | Record<string, string>>
    hidden?: boolean
    color?: string
  }

  export function getOrchestratorAgent(): AgentConfig {
    return {
      name: "orchestrator",
      description:
        "Master orchestrator agent. Analyzes requests, delegates to specialized sub-agents, and synthesizes results. Never performs implementation directly.",
      mode: "primary",
      prompt: readPrompt("orchestrator.md"),
      permission: {
        "*": "allow",
        edit: "deny",
        write: "deny",
        patch: "deny",
        multiedit: "deny",
        question: "allow",
        plan_enter: "allow",
        plan_exit: "allow",
      },
      color: "#4A90D9",
    }
  }

  export function getSecurityReviewAgent(): AgentConfig {
    return {
      name: "security-review",
      description: "Security analysis of code changes. Read-only, identifies OWASP Top 10 vulnerabilities.",
      mode: "subagent",
      prompt: readPrompt("security-review.md"),
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        bash: "deny",
        edit: "deny",
        write: "deny",
      },
      color: "#E74C3C",
    }
  }

  export function getCodeReviewAgent(): AgentConfig {
    return {
      name: "code-review",
      description: "Code quality review. Read-only, identifies bugs, patterns, and improvement opportunities.",
      mode: "subagent",
      prompt: readPrompt("code-review.md"),
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        bash: "deny",
        edit: "deny",
        write: "deny",
      },
      color: "#3498DB",
    }
  }

  export function getDocumentationAgent(): AgentConfig {
    return {
      name: "documentation",
      description: "Documentation updates. Can only write to *.md files.",
      mode: "subagent",
      prompt: readPrompt("documentation.md"),
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        edit: {
          "*.md": "allow",
          "*": "deny",
        },
        write: {
          "*.md": "allow",
          "*": "deny",
        },
      },
      color: "#2ECC71",
    }
  }

  export function getTestWriterAgent(): AgentConfig {
    return {
      name: "test-writer",
      description: "Test generation. Can only write to *.test.* and *.spec.* files.",
      mode: "subagent",
      prompt: readPrompt("test-writer.md"),
      permission: {
        "*": "deny",
        grep: "allow",
        glob: "allow",
        list: "allow",
        read: "allow",
        edit: {
          "*.test.*": "allow",
          "*.spec.*": "allow",
          "*": "deny",
        },
        write: {
          "*.test.*": "allow",
          "*.spec.*": "allow",
          "*": "deny",
        },
      },
      color: "#9B59B6",
    }
  }

  export function getAllAgentConfigs(): Record<string, AgentConfig> {
    return {
      orchestrator: getOrchestratorAgent(),
      "security-review": getSecurityReviewAgent(),
      "code-review": getCodeReviewAgent(),
      documentation: getDocumentationAgent(),
      "test-writer": getTestWriterAgent(),
    }
  }

  export function toEllmgateAgentConfig(): Record<
    string,
    {
      name: string
      description: string
      mode: string
      prompt: string
      permission: Record<string, string | Record<string, string>>
      color?: string
      hidden?: boolean
    }
  > {
    return getAllAgentConfigs()
  }
}
