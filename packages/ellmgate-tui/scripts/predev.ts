#!/usr/bin/env bun
import { join } from "node:path"
import {
  buildDevSidecars,
  ENGINE_SIGNING_ID,
  ensureKeychainHelper,
  executable,
  hostTarget,
  type Profile,
  place,
  signOnMac,
  tuiTargetDir,
} from "../../../scripts/dev-sidecars"

export function requestedProfile(args: readonly string[]): Profile {
  return args.includes("--release") ? "release" : "debug"
}

export function besideTui(profile: Profile, name: string, target: string = hostTarget()): string {
  return executable(join(tuiTargetDir(), profile, name), target)
}

async function placeBesideTui(profile: Profile): Promise<void> {
  const target = hostTarget()
  const built = await buildDevSidecars({ target, profile })
  const engine = place(built.engine, besideTui(profile, "ellmgate-engine", target))
  await signOnMac(engine, ENGINE_SIGNING_ID)
  place(built.netproxy, besideTui(profile, "ellmgate-netproxy", target))
  const helper = await ensureKeychainHelper()
  if (helper) place(helper, join(tuiTargetDir(), profile, "ellmgate-keychain-helper"))
}

if (import.meta.main) await placeBesideTui(requestedProfile(Bun.argv.slice(2)))
