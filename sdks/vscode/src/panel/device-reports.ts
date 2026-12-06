import type { z } from "zod"
import { zDeviceReport, zListDeviceReportsResponse } from "@ellmgate-ai/sdk/engine-zod"
import { engineHeadersWithoutWorkspace, engineUrl, type EngineTarget } from "./engine-v1"
import { MAX_DEVICE_REPORTS } from "./protocol"
const LISTED = 200

export type DeviceReport = z.infer<typeof zDeviceReport>

export type DeviceReportsAnswer = { readonly status: number; readonly json: () => Promise<unknown> }

export type DeviceReportsRequest = (
  url: string,
  init: { readonly method: "GET"; readonly headers: Record<string, string> },
) => Promise<DeviceReportsAnswer>

async function bodyOf(answer: DeviceReportsAnswer): Promise<unknown> {
  try {
    return await answer.json()
  } catch {
    return undefined
  }
}

export function deviceReportsOf(status: number, body: unknown): readonly DeviceReport[] {
  if (status !== LISTED) return []
  const parsed = zListDeviceReportsResponse.safeParse(body)
  return parsed.success ? parsed.data.data.slice(0, MAX_DEVICE_REPORTS) : []
}

export async function fetchDeviceReports(
  target: Omit<EngineTarget, "directory">,
  request: DeviceReportsRequest,
): Promise<readonly DeviceReport[]> {
  try {
    const answer = await request(engineUrl(target, "/system/device-reports"), {
      method: "GET",
      headers: engineHeadersWithoutWorkspace(target, { Accept: "application/json" }),
    })
    return deviceReportsOf(answer.status, await bodyOf(answer))
  } catch {
    return []
  }
}
