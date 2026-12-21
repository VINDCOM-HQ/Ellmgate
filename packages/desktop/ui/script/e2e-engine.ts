import path from "node:path"
import { z } from "zod"

export type SandboxLayout = {
  home: string
  share: string
  cache: string
  config: string
  state: string
  localAppData: string
  roamingAppData: string
  managed: string
  keys: string
  temp: string
}

const ALLOWED_INHERITED_KEYS = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "SYSTEMDRIVE",
  "LANG",
  "LC_ALL",
  "TZ",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "RUST_BACKTRACE",
])

const INSECURE_STORAGE_WARNING = "insecure test storage is active"
const ISOLATED_MACHINE_WARNING = "isolated test machine is active"

export function sandboxLayout(sandbox: string): SandboxLayout {
  const at = (name: string) => path.join(sandbox, name)
  return {
    home: at("home"),
    share: at("share"),
    cache: at("cache"),
    config: at("config"),
    state: at("state"),
    localAppData: at("local-app-data"),
    roamingAppData: at("roaming-app-data"),
    managed: at("managed"),
    keys: at("storage-keys"),
    temp: at("temp"),
  }
}

export function engineEnvironment(
  sandbox: string,
  projectDir: string,
  inherited: Record<string, string | undefined>,
): Record<string, string> {
  const layout = sandboxLayout(sandbox)
  const kept = Object.entries(inherited).filter(
    (entry): entry is [string, string] => entry[1] !== undefined && ALLOWED_INHERITED_KEYS.has(entry[0].toUpperCase()),
  )
  return {
    ...Object.fromEntries(kept),
    ELLMGATE_TEST_HOME: layout.home,
    HOME: layout.home,
    USERPROFILE: layout.home,
    LOCALAPPDATA: layout.localAppData,
    APPDATA: layout.roamingAppData,
    XDG_DATA_HOME: layout.share,
    XDG_CACHE_HOME: layout.cache,
    XDG_CONFIG_HOME: layout.config,
    XDG_STATE_HOME: layout.state,
    TEMP: layout.temp,
    TMP: layout.temp,
    TMPDIR: layout.temp,
    ELLMGATE_MANAGED_CONFIG_DIR: layout.managed,
    ELLMGATE_INSECURE_TEST_STORAGE_KEY_DIR: layout.keys,
    ELLMGATE_REQUIRE_INSECURE_TEST_STORAGE: "1",
    ELLMGATE_ENTERPRISE: "false",
    ELLMGATE_ENV: "development",
    ELLMGATE_DIRECTORY: projectDir,
  }
}

const CargoArtifact = z.object({
  reason: z.string().optional(),
  target: z.object({ name: z.string().optional(), kind: z.array(z.string()).optional() }).optional(),
  executable: z.string().nullable().optional(),
})
type CargoArtifact = z.infer<typeof CargoArtifact>

function parseCargoMessage(line: string): CargoArtifact | undefined {
  try {
    const parsed = CargoArtifact.safeParse(JSON.parse(line))
    return parsed.success ? parsed.data : undefined
  } catch {
    return undefined
  }
}

export function engineExecutableFromCargoMessages(output: string): string {
  const executable = output
    .split("\n")
    .map(parseCargoMessage)
    .filter((message) => message?.reason === "compiler-artifact")
    .find((message) => message?.target?.name === "ellmgate-engine" && message.target.kind?.includes("bin"))?.executable
  if (!executable) throw new Error("cargo did not produce the ellmgate-engine binary")
  return executable
}

export function seedModel(value: string): { providerId: string; modelId: string } {
  const separator = value.indexOf("/")
  const providerId = value.slice(0, separator)
  const modelId = value.slice(separator + 1)
  if (separator <= 0 || !modelId) throw new Error(`expected a provider/model value, got "${value}"`)
  return { providerId, modelId }
}

export function insecureStorageProbeArgs(): string[] {
  return ["serve", "--hostname", "192.0.2.1", "--port", "0"]
}

export function reportsIsolatedTestEngine(output: string): boolean {
  return output.includes(INSECURE_STORAGE_WARNING) && output.includes(ISOLATED_MACHINE_WARNING)
}
