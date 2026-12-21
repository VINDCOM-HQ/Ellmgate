import * as vscode from "vscode"
import { fetchEngine } from "../panel/engine-fetch"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { AgentConnection } from "../panel/agent-server"
import {
  ENROLMENT_NEEDS_ADMINISTRATOR,
  createVsCodeEnrollment,
  describeStatus,
  isEnrolmentUri,
  type EngineFetch,
} from "./enrollment-core"

export type EngineHost = {
  readonly connection: () => Promise<AgentConnection>
}

const engineFetch: EngineFetch = async (url, init) => {
  const response = await fetchEngine(url, init)
  return { status: response.status, body: response.body }
}

export function registerEnrollment(context: vscode.ExtensionContext, host: EngineHost): void {
  const enrollment = createVsCodeEnrollment({ connection: host.connection, request: engineFetch })

  context.subscriptions.push(
    vscode.commands.registerCommand("ellmgate.enrollment.status", async () => {
      const status = await enrollment.status()
      if (!status.ok) {
        void vscode.window.showErrorMessage(EngineEnrollment.messageFor(status.code))
        return
      }
      void vscode.window.showInformationMessage("Device enrolment", {
        modal: true,
        detail: describeStatus(status.value).join("\n"),
      })
    }),
    vscode.window.registerUriHandler({
      handleUri: (uri) => {
        if (isEnrolmentUri(uri.path)) void vscode.window.showErrorMessage(ENROLMENT_NEEDS_ADMINISTRATOR)
      },
    }),
  )
}
