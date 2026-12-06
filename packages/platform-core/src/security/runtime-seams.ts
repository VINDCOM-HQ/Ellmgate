import { z } from "zod"

declare const ELLMGATE_RUNTIME_SEAMS: boolean | undefined

export const SEAM_KEYS = {
  keychainHelper: "ellmgate.platform-core.seam.keychain-helper",
  managedPaths: "ellmgate.platform-core.seam.managed-paths",
  testRuntime: "ellmgate.platform-core.seam.test-runtime",
} as const

export type SeamKey = (typeof SEAM_KEYS)[keyof typeof SEAM_KEYS]

export const KeychainHelperSeam = z.object({
  managed: z.boolean().optional(),
  trustedOwnerUid: z.number().int().nonnegative().optional(),
})
export type KeychainHelperSeam = z.infer<typeof KeychainHelperSeam>

export const ManagedPathsSeam = z.object({
  userDir: z.string().optional(),
})
export type ManagedPathsSeam = z.infer<typeof ManagedPathsSeam>

export const TestRuntimeSeam = z.object({ isolated: z.literal(true) })

export function runtimeSeamsCompiled(): boolean {
  return typeof ELLMGATE_RUNTIME_SEAMS !== "undefined" && ELLMGATE_RUNTIME_SEAMS === true
}

export function readSeam<T>(key: SeamKey, schema: z.ZodType<T>): T | undefined {
  if (typeof ELLMGATE_RUNTIME_SEAMS === "undefined" || ELLMGATE_RUNTIME_SEAMS !== true) return undefined
  const value: unknown = Reflect.get(globalThis, Symbol.for(key))
  const parsed = schema.safeParse(value)
  return parsed.success ? parsed.data : undefined
}
