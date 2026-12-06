import type { JSX } from "solid-js"

export type ClassInput = {
  readonly class?: string
  readonly classList?: JSX.CustomAttributes<HTMLElement>["classList"]
}

export function mergeClassList(input: ClassInput): Record<string, boolean | undefined> {
  const base = input.classList ?? {}
  return input.class ? { ...base, [input.class]: true } : { ...base }
}
