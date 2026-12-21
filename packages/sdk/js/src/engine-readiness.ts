import type { ChildProcess } from "node:child_process"
import { createInterface } from "node:readline"
import { engineListeningUrl } from "./engine-launch.js"

export { engineListeningUrl as parseEngineListenUrl } from "./engine-launch.js"

export type ReadinessWatch = {
  child: ChildProcess
  allowDevelopmentHttp: boolean
  timeoutMs: number
  signal?: AbortSignal
  onFailure: () => void
}

function discard(): void {}

function exitMessage(code: number | null, transcript: string): string {
  const detail = transcript.trim() === "" ? "" : `\nEngine output: ${transcript}`
  return `ellmgate engine exited with code ${code} before it was ready${detail}`
}

export function awaitEngineReady({ child, allowDevelopmentHttp, timeoutMs, signal, onFailure }: ReadinessWatch): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const transcript: string[] = []
    const stdoutLines = child.stdout ? createInterface({ input: child.stdout }) : undefined
    const recordStderr = (chunk: Buffer) => transcript.push(chunk.toString())
    let done = false

    const release = () => {
      clearTimeout(deadline)
      signal?.removeEventListener("abort", onAbort)
      child.stderr?.off("data", recordStderr)
      child.stderr?.on("data", discard)
      stdoutLines?.close()
      child.stdout?.on("data", discard)
      child.stdout?.resume()
    }
    const succeed = (url: string) => {
      if (done) return
      done = true
      release()
      resolve(url)
    }
    const abandon = (message: string) => {
      if (done) return
      done = true
      release()
      onFailure()
      reject(new Error(message))
    }
    const onAbort = () => abandon("ellmgate engine startup aborted")
    const deadline = setTimeout(
      () => abandon(`ellmgate engine did not report readiness within ${timeoutMs}ms`),
      timeoutMs,
    )

    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener("abort", onAbort)
    stdoutLines?.on("line", (line) => {
      transcript.push(`${line}\n`)
      const url = engineListeningUrl(line, allowDevelopmentHttp)
      if (url) succeed(url)
      else if (!allowDevelopmentHttp && engineListeningUrl(line, true)) abandon("ellmgate engine must use HTTPS")
    })
    child.stderr?.on("data", recordStderr)
    child.on("exit", (code) => abandon(exitMessage(code, transcript.join(""))))
    child.on("error", (error) => abandon(`could not start the ellmgate engine: ${error.message}`))
  })
}
