export type SubagentRunStatus = "running" | "done" | "error"

export type SubagentRun = {
  id: string
  subagentType: string
  description: string
  prompt: string
  status: SubagentRunStatus
  response: string
  errorMessage?: string
}

export type SubagentGatewayEvent =
  | {
      type: "subagent_start"
      id: string
      subagentType: string
      description: string
      prompt: string
    }
  | { type: "subagent_delta"; id: string; content: string }
  | { type: "subagent_done"; id: string; status: string }
  | { type: "subagent_error"; id: string; message: string }

export function reduceSubagentRuns(runs: SubagentRun[], event: SubagentGatewayEvent): SubagentRun[] {
  switch (event.type) {
    case "subagent_start": {
      const next: SubagentRun = {
        id: event.id,
        subagentType: event.subagentType,
        description: event.description,
        prompt: event.prompt,
        status: "running",
        response: "",
      }
      const existing = runs.findIndex((r) => r.id === event.id)
      if (existing >= 0) {
        return runs.map((r, i) => (i === existing ? { ...next, response: r.response } : r))
      }
      return [...runs, next]
    }
    case "subagent_delta": {
      return runs.map((r) => (r.id === event.id ? { ...r, response: r.response + event.content } : r))
    }
    case "subagent_done": {
      return runs.map((r) => (r.id === event.id ? { ...r, status: "done" } : r))
    }
    case "subagent_error": {
      return runs.map((r) => (r.id === event.id ? { ...r, status: "error", errorMessage: event.message } : r))
    }
    default:
      return runs
  }
}
