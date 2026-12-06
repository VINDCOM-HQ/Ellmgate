import stripAnsi from "strip-ansi"

const FENCE = "```"

export function shellTranscript(command: string, output: string): string {
  const body = output ? `\n\n${stripAnsi(output)}` : ""
  return `${FENCE}command\n$ ${command}${body}\n${FENCE}`
}
