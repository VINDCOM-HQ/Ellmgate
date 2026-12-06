import { userRuntimeFolder } from "@vindcom/platform-core/security/user-runtime-folder"
import type { ReleasePolicy } from "../enterprise/release-policy"

export function socketBase(
  build: ReleasePolicy.Build,
  env: ReleasePolicy.Environment = process.env,
  osFolder: () => string = () => userRuntimeFolder(),
): string {
  if (typeof ELLMGATE_RELEASE_BUILD !== "undefined" && ELLMGATE_RELEASE_BUILD === true) return osFolder()
  if (build === "release") return osFolder()
  const runtime = env.XDG_RUNTIME_DIR
  return runtime && runtime.length > 0 ? runtime : "/tmp"
}
