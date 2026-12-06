export const VERSIONED_BINARIES = ["ellmgate-engine", "ellmgate-tui", "ellmgate-netproxy", "ellmgate-sandbox"] as const

export type VersionedBinary = (typeof VERSIONED_BINARIES)[number]

export type BinaryReport = {
  readonly name: string
  readonly output: string
}

export type BinaryPath = {
  readonly name: string
  readonly path: string
}

export function reportedVersion(output: string): string {
  const line = output
    .split(/\r?\n/)
    .map((text) => text.trim())
    .find((text) => text.length > 0)
  return line?.split(/\s+/).at(-1) ?? ""
}

export function versionProblems(expected: string, reports: readonly BinaryReport[]): readonly string[] {
  return reports.flatMap((report) => {
    const reported = reportedVersion(report.output)
    return reported === expected
      ? []
      : [`${report.name} reports ${JSON.stringify(reported)} for --version, expected ${JSON.stringify(expected)}`]
  })
}

async function versionOutput(binary: BinaryPath): Promise<BinaryReport> {
  try {
    const child = Bun.spawn([binary.path, "--version"], { stdout: "pipe", stderr: "ignore", stdin: "ignore" })
    const [output, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    return { name: binary.name, output: code === 0 ? output : "" }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`${binary.name} at ${binary.path} could not be run: ${reason}`)
  }
}

export async function checkBinaryVersions(expected: string, binaries: readonly BinaryPath[]): Promise<void> {
  const reports = await Promise.all(binaries.map(versionOutput))
  const problems = versionProblems(expected, reports)
  if (problems.length > 0) throw new Error(problems.join("\n"))
}
