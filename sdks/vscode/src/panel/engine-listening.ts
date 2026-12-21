import { engineListeningUrl } from "@ellmgate-ai/sdk/engine-launch"

export namespace EngineListening {
  const MAX_LINE_BYTES = 64 * 1024

  export type Reader = { readonly push: (chunk: string) => string | undefined }

  export function reader(allowDevelopmentHttp = false): Reader {
    const state = { pending: "", discarding: false }
    return {
      push: (chunk) => {
        const lines = (state.pending + chunk).split("\n")
        const rest = lines.pop() ?? ""
        const complete = state.discarding ? lines.slice(1) : lines
        if (lines.length > 0) state.discarding = false
        state.discarding = state.discarding || rest.length > MAX_LINE_BYTES
        state.pending = state.discarding ? "" : rest
        for (const line of complete) {
          const url = engineListeningUrl(line, allowDevelopmentHttp)
          if (url !== undefined) return url
        }
        return undefined
      },
    }
  }
}
