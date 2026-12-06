import * as vscode from "vscode"
import { fetch } from "undici"
import { EngineEnrollment } from "@vindcom/platform-core/enrollment/engine-enrollment"
import type { EnrollmentFlow } from "@vindcom/platform-core/enrollment/enrollment-flow"
import type { EnrollmentTarget } from "@vindcom/platform-core/enrollment/enrollment-target"
import type { AgentConnection } from "../panel/agent-server"
import {
  createVsCodeEnrollment,
  describeStatus,
  inputFromUri,
  outcomeMessage,
  warningMessage,
  type EngineFetch,
} from "./enrollment-core"

export type EngineHost = {
  readonly connection: () => Promise<AgentConnection>
  readonly restartEngine: () => Promise<void>
  readonly endSession: () => Promise<void>
  readonly enrolled?: () => void
}

const CONTINUE = "Continue"
const MATCHES = "Fingerprints match, enrol"
const UNENROL = "Unenrol"
const RELOAD = "Reload Window"

const engineFetch: EngineFetch = async (url, init) => {
  const response = await fetch(url, init)
  return { status: response.status, body: response.body }
}

async function confirmHost(preview: EnrollmentTarget.Preview): Promise<boolean> {
  const detail = [
    "Ellmgate will contact this address next. Check that it is your organisation's admin console before you continue.",
    "",
    preview.host,
    ...preview.warnings.map((warning) => `\n${warningMessage(warning)}`),
  ].join("\n")
  const choice = await vscode.window.showWarningMessage(
    "Enrol this device with this admin console?",
    { modal: true, detail },
    CONTINUE,
  )
  return choice === CONTINUE
}

async function confirmFingerprint(prompt: EnrollmentFlow.FingerprintPrompt): Promise<boolean> {
  const detail = [
    "Compare this fingerprint with the one your administrator gave you (Admin Console, Device enrolment, This deployment). Nothing is saved until you confirm.",
    "",
    `Admin console: ${prompt.host}`,
    `Deployment fingerprint: ${prompt.formatted}`,
  ].join("\n")
  const choice = await vscode.window.showWarningMessage(
    "Confirm the deployment fingerprint",
    { modal: true, detail },
    MATCHES,
  )
  return choice === MATCHES
}

async function offerReload(text: string): Promise<void> {
  const choice = await vscode.window.showInformationMessage(text, RELOAD)
  if (choice === RELOAD) await vscode.commands.executeCommand("workbench.action.reloadWindow")
}

async function report(outcome: EnrollmentFlow.Outcome): Promise<void> {
  const message = outcomeMessage(outcome)
  if (outcome.kind === "enrolled" && outcome.restartRequired) {
    await offerReload(message.text)
    return
  }
  if (message.level === "error") {
    void vscode.window.showErrorMessage(message.text)
    return
  }
  void vscode.window.showInformationMessage(message.text)
}

async function askForTarget(): Promise<EnrollmentFlow.Input | null> {
  const first = await vscode.window.showInputBox({
    title: "Enrol this device",
    prompt: "Paste the enrolment link from IT, or the admin console address (https://…).",
    ignoreFocusOut: true,
    password: true,
  })
  const value = first?.trim()
  if (!value) return null
  if (value.startsWith("ellmgate://")) return { kind: "link", link: value }
  const token = await vscode.window.showInputBox({
    title: "Enrol this device",
    prompt: "Enter the enrolment token from IT.",
    ignoreFocusOut: true,
    password: true,
  })
  return token?.trim() ? { kind: "console", consoleUrl: value, token: token.trim() } : null
}

export function registerEnrollment(context: vscode.ExtensionContext, host: EngineHost): void {
  const enrollment = createVsCodeEnrollment({
    connection: host.connection,
    request: engineFetch,
    prompts: { confirmHost, confirmFingerprint },
    restart: host.restartEngine,
    endSession: host.endSession,
  })

  const enrol = async (input: EnrollmentFlow.Input) => {
    const outcome = await enrollment.enrol(input)
    await report(outcome)
    if (outcome.kind === "enrolled" && !outcome.restartRequired) host.enrolled?.()
  }

  context.subscriptions.push(
    vscode.commands.registerCommand("ellmgate.enrollment.enrol", async () => {
      const input = await askForTarget()
      if (input) await enrol(input)
    }),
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
    vscode.commands.registerCommand("ellmgate.enrollment.unenrol", async () => {
      const choice = await vscode.window.showWarningMessage(
        "Unenrol this device?",
        {
          modal: true,
          detail:
            "Unenrolling removes this device's enrolment, cached configuration and sign-in for your account. The Ellmgate engine restarts afterwards.",
        },
        UNENROL,
      )
      if (choice !== UNENROL) return
      const result = await enrollment.unenroll()
      if (!result.ok) {
        void vscode.window.showErrorMessage(EngineEnrollment.messageFor(result.code))
        return
      }
      await host.restartEngine().catch(() => undefined)
      await offerReload("This device is unenrolled. Reload the window to finish.")
    }),
    vscode.window.registerUriHandler({
      handleUri: async (uri) => {
        const input = inputFromUri({ path: uri.path, query: uri.query, fragment: uri.fragment })
        if (input) await enrol(input)
      },
    }),
  )
}
