import type { ReleasePolicy } from "../enterprise/release-policy"

export class EngineStartError extends Error {
  override readonly name = "EngineStartError"
}

export namespace EngineStart {
  const RELEASE_WAIT_MS = 20_000
  const DEVELOPMENT_WAIT_MS = 120_000
  const OUTPUT_LINES = 12
  const ESCAPE = String.fromCharCode(27)
  const CONTROL_SEQUENCE = /^\[[0-9;?]*[A-Za-z]/

  export type Stage = "silent" | "started" | "listening"

  export function waitMs(build: ReleasePolicy.Build): number {
    return build === "development" ? DEVELOPMENT_WAIT_MS : RELEASE_WAIT_MS
  }

  export function attempts(build: ReleasePolicy.Build, intervalMs: number): number {
    return Math.max(1, Math.ceil(waitMs(build) / intervalMs))
  }

  export function stage(output: string, listening: boolean): Stage {
    if (listening) return "listening"
    return output.trim() === "" ? "silent" : "started"
  }

  function withoutEscapes(line: string): string {
    const [first = "", ...rest] = line.split(ESCAPE)
    return first + rest.map((part) => part.replace(CONTROL_SEQUENCE, "")).join("")
  }

  export function lastLines(output: string): string[] {
    return output
      .split(/\r?\n/)
      .map(withoutEscapes)
      .filter((line) => line.trim() !== "")
      .slice(-OUTPUT_LINES)
  }

  function withOutput(summary: string, output: string): string {
    const lines = lastLines(output)
    if (lines.length === 0) return `${summary} The engine printed nothing.`
    return `${summary} The engine's last output:\n${lines.map((line) => `  ${line}`).join("\n")}`
  }

  export function launchFailed(build: ReleasePolicy.Build, cliPath: string, reason: string): string {
    const failed = `Failed to launch "${cliPath}": ${reason}`
    if (build === "release") return failed
    return `${failed}\nBuild the development engine into sdks/vscode/bin with \`bun run bundle-engine\` (\`bun run dev\` runs it first), or point the ellmgate.cliPath setting at an engine.`
  }

  export function exited(code: number | null, output: string): string {
    return withOutput(`The Ellmgate engine stopped while starting (exit code ${code ?? "none"}).`, output)
  }

  function hint(build: ReleasePolicy.Build, current: Stage): string {
    if (build === "release") return "Reload the window. If this keeps happening, ask IT."
    if (current === "silent") {
      return "A freshly built debug engine can be slow to start the first time; reload the window to try again, and check that the engine in bin/ runs with --version."
    }
    return "If the engine is still busy, reload the window; if it hangs, start it on its own with `bun run serve:agent` to see what it is doing."
  }

  export function timedOut(build: ReleasePolicy.Build, current: Stage, output: string): string {
    const seconds = Math.round(waitMs(build) / 1000)
    return `${withOutput(summary(current, seconds), output)}\n${hint(build, current)}`
  }

  function summary(current: Stage, seconds: number): string {
    if (current === "silent") return `The Ellmgate engine did not start within ${seconds} s.`
    if (current === "started") {
      return `The Ellmgate engine started but did not open its local connection within ${seconds} s.`
    }
    return `The Ellmgate engine opened its local connection but did not answer its health check within ${seconds} s.`
  }
}
