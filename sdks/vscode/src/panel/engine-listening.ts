import { engineListeningPort, engineLoopbackUrl } from "@ellmgate-ai/sdk/engine-launch"

export namespace EngineListening {
  const MAX_LINE_BYTES = 64 * 1024

  export function port(line: string): number | undefined {
    return engineListeningPort(line)
  }

  export function baseUrl(listeningPort: number): string {
    return engineLoopbackUrl(listeningPort)
  }

  export type Reader = { readonly push: (chunk: string) => number | undefined }

  export function reader(): Reader {
    const state = { pending: "", discarding: false }
    return {
      push: (chunk) => {
        const lines = (state.pending + chunk).split("\n")
        const rest = lines.pop() ?? ""
        const complete = state.discarding ? lines.slice(1) : lines
        if (lines.length > 0) state.discarding = false
        state.discarding = state.discarding || rest.length > MAX_LINE_BYTES
        state.pending = state.discarding ? "" : rest
        return complete.map(port).find((found) => found !== undefined)
      },
    }
  }
}
