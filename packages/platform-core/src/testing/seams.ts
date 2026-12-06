import { SEAM_KEYS, type KeychainHelperSeam, type ManagedPathsSeam, type SeamKey } from "../security/runtime-seams"

function writeSeam(key: SeamKey, value: object | undefined): void {
  Reflect.set(globalThis, Symbol.for(key), value)
}

export function setKeychainHelperTestSeam(seam: KeychainHelperSeam | undefined): void {
  writeSeam(SEAM_KEYS.keychainHelper, seam)
}

export function setManagedPathsForTests(seam: ManagedPathsSeam | undefined): void {
  writeSeam(SEAM_KEYS.managedPaths, seam)
}

export function enableTestRuntimeIsolation(): void {
  writeSeam(SEAM_KEYS.testRuntime, { isolated: true })
}

export function disableTestRuntimeIsolation(): void {
  writeSeam(SEAM_KEYS.testRuntime, undefined)
}

export function enableRuntimeSeamsForTests(): void {
  Reflect.set(globalThis, "ELLMGATE_RUNTIME_SEAMS", true)
}
