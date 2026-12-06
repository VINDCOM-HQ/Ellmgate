export function buildTaskToolDefinition(
  subagents: ReadonlyArray<{ name: string; description: string | null; specialty?: string | null }>,
): {
  name: string
  description: string
  parameters: Record<string, unknown>
} {
  const agentLines = subagents
    .map((a) => `- ${a.name}${a.specialty ? ` [${a.specialty}]` : ""}: ${a.description ?? "Specialized sub-agent."}`)
    .join("\n")

  return {
    name: "task",
    description: `Launch a specialized sub-agent to handle a focused task autonomously. Available sub-agents:\n${agentLines}`,
    parameters: {
      type: "object",
      properties: {
        description: {
          type: "string",
          description: "A short (3-5 words) description of the task",
        },
        prompt: {
          type: "string",
          description:
            "Detailed instructions for the sub-agent; include what to return in the final answer. Defaults to description when omitted.",
        },
        subagent_type: {
          type: "string",
          enum: subagents.map((a) => a.name),
          description: "The sub-agent persona to invoke",
        },
      },
      required: ["description", "subagent_type"],
    },
  }
}
