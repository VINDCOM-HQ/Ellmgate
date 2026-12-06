import { useEngineClient } from "@/context/engine/engine-client"
import { createSessionExportClient, type SessionExportClient } from "./client"

export function useSessionExportClient(directory: () => string | undefined): () => SessionExportClient {
  const engine = useEngineClient()
  return () =>
    createSessionExportClient({
      baseUrl: engine.url,
      fetch: (input, init) => engine.fetch(input, init),
      directory: directory() || undefined,
    })
}
