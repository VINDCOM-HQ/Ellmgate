import { existsSync } from "node:fs"
import path from "node:path"
import { build, type Plugin, type Rolldown } from "vite"

export const THREAT_FEED_WORKER_DEFINE = "__ELLMGATE_THREAT_FEED_WORKER__"

type BuildResult = Awaited<ReturnType<typeof build>>

export function threatFeedWorkerEntry(root: string): string {
  return path.resolve(root, "../../ee/admin-console-enterprise/src/web-threat-feeds/pack-worker.ts")
}

function isBundleOutput(value: Rolldown.RolldownOutput | Rolldown.RolldownWatcher): value is Rolldown.RolldownOutput {
  return "output" in value
}

function bundleOutputs(result: BuildResult): Rolldown.RolldownOutput[] {
  return (Array.isArray(result) ? result : [result]).filter(isBundleOutput)
}

export async function bundleThreatFeedWorker(root: string): Promise<string> {
  const result = await build({
    configFile: false,
    root,
    logLevel: "warn",
    ssr: { noExternal: true, target: "node" },
    build: {
      ssr: threatFeedWorkerEntry(root),
      write: false,
      minify: false,
      sourcemap: false,
      rolldownOptions: { output: { format: "es", codeSplitting: false } },
    },
  })
  const chunk = bundleOutputs(result)
    .flatMap((output) => output.output)
    .find((item) => item.type === "chunk")
  if (!chunk?.code) throw new Error("The threat feed pack worker bundle is empty")
  return chunk.code
}

export function threatFeedWorkerPlugin(root: string): Plugin {
  return {
    name: "ellmgate-threat-feed-worker",
    async config(_config, env) {
      if (env.command !== "build" || !existsSync(threatFeedWorkerEntry(root))) return {}
      const source = await bundleThreatFeedWorker(root)
      return { define: { [THREAT_FEED_WORKER_DEFINE]: JSON.stringify(source) } }
    },
  }
}
