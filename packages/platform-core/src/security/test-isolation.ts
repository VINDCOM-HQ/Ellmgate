import os from "node:os"
import path from "node:path"
import { SEAM_KEYS, TestRuntimeSeam, readSeam } from "./runtime-seams"

export namespace TestIsolation {
  export const REAL_KEYSTORE_OPT_IN = "ELLMGATE_ALLOW_REAL_KEYSTORE_IN_TESTS"

  export function isTestRuntime(): boolean {
    return readSeam(SEAM_KEYS.testRuntime, TestRuntimeSeam)?.isolated === true
  }

  export function guardDir(name: string): string {
    return path.join(os.tmpdir(), `ellmgate-test-guard-${process.pid}`, name)
  }

  export function managedDirFallback(platformDefault: () => string): string {
    return isTestRuntime() ? guardDir("managed") : platformDefault()
  }

  export function realKeystoreAllowed(): boolean {
    return !isTestRuntime() || process.env[REAL_KEYSTORE_OPT_IN] === "1"
  }
}
