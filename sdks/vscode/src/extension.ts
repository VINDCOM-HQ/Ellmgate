import * as vscode from "vscode"
import { ClientAudit } from "./enterprise/client-audit"
import { registerEnrollment } from "./enterprise/enrollment-commands"
import { EXTENSION_LOG_CHANNEL, bindExtensionLog, extensionLog } from "./enterprise/extension-log"
import * as gate from "./enterprise/gate"
import { refreshManagedLogLevelFrom } from "./enterprise/managed-log-level"
import { Notifications } from "./enterprise/notifications"
import { ReleasePolicy } from "./enterprise/release-policy"
import { StatusBar } from "./enterprise/status-bar"
import type { EnterpriseState } from "./enterprise/types"
import { PanelController } from "./panel/panel-controller"
import { licenceGuard } from "./tui/licence-guard"
import { tuiCommands } from "./tui/tui-commands"
import { closeTuiTerminals, tuiTerminals, type TuiTerminals } from "./tui/tui-terminals"
import { latch } from "./panel/latch"
import { createBoot, errorName, type Boot } from "./panel/boot"

type Runtime = {
  enterprise: EnterpriseState | null
  terminals?: TuiTerminals
  surfaces: readonly vscode.Disposable[] | null
}

const runtime: Runtime = { enterprise: null, surfaces: null }

function buildKind(context: vscode.ExtensionContext): ReleasePolicy.Build {
  if (ELLMGATE_RELEASE_BUILD) return "release"
  return ReleasePolicy.build(context.extensionMode === vscode.ExtensionMode.Production)
}

function panelCommands(panel: PanelController): vscode.Disposable[] {
  const bindings: Array<[string, () => unknown]> = [
    ["ellmgate.focusPanel", () => panel.reveal()],
    ["ellmgate.openInEditor", () => panel.openInEditor()],
    ["ellmgate.newSession", () => panel.newSession()],
    ["ellmgate.signIn", () => panel.signInFromCommand()],
    ["ellmgate.signOut", () => panel.signOut()],
    ["ellmgate.addSelectionToChat", () => panel.addSelectionToChat()],
    ["ellmgate.attachCurrentFile", () => panel.attachCurrentFile()],
    ["ellmgate.attachSelection", () => panel.attachSelection()],
    ["ellmgate.explain", () => panel.runEditorAction("explain")],
    ["ellmgate.fix", () => panel.runEditorAction("fix")],
  ]
  return bindings.map(([id, run]) => vscode.commands.registerCommand(id, run))
}

async function enterpriseSurfaces(
  enterprise: EnterpriseState,
  onLicenceChanged: () => void,
): Promise<readonly vscode.Disposable[]> {
  return [StatusBar.create(enterprise), Notifications.create(enterprise), gate.onLicenseUpdated(onLicenceChanged)]
}

function releaseSurfaces(): void {
  const surfaces = runtime.surfaces ?? []
  runtime.surfaces = null
  surfaces.forEach((surface) => surface.dispose())
}

export async function activate(context: vscode.ExtensionContext) {
  const logChannel = vscode.window.createOutputChannel(EXTENSION_LOG_CHANNEL, { log: true })
  context.subscriptions.push(logChannel, bindExtensionLog(logChannel))
  const build = buildKind(context)
  extensionLog().info(`Activating Ellmgate ${EXTENSION_VERSION} (${build} build)`)
  try {
    const boot = registerSurfaces(context, build, () => logChannel.show(true))
    void boot.start()
  } catch (error) {
    extensionLog().error("Ellmgate could not activate", { errorName: errorName(error) })
    throw error
  }
}

function registerSurfaces(context: vscode.ExtensionContext, build: ReleasePolicy.Build, showLog: () => void): Boot {
  const panelHandle = latch<PanelController>()
  const bootHandle = latch<Boot>()
  ClientAudit.outbox.bind(async () => (await panelHandle.ready).engineConnection())
  registerEnrollment(context, {
    connection: async () => (await panelHandle.ready).engineConnection(),
    restartEngine: async () => (await panelHandle.ready).restartEngine(),
    endSession: async () => {
      await (await panelHandle.ready).signOutEngine().catch(() => undefined)
      await gate.endSession()
    },
    enrolled: () => void bootHandle.ready.then((started) => started.retry()),
  })

  const enterprise = () => runtime.enterprise
  const guard = licenceGuard(enterprise, closeTuiTerminals, async () => (await panelHandle.ready).gateSettled())
  const signedIn = async (state: EnterpriseState): Promise<void> => {
    runtime.enterprise = state
    void refreshManagedLogLevelFrom(() => panel.engineConnection())
    if (runtime.surfaces) return
    const building: readonly vscode.Disposable[] = []
    runtime.surfaces = building
    const built = await enterpriseSurfaces(state, guard.onLicenceChanged)
    if (runtime.surfaces !== building) {
      built.forEach((surface) => surface.dispose())
      return
    }
    runtime.surfaces = built
  }
  const accountSwitched = (): void => {
    runtime.enterprise = null
    closeTuiTerminals()
    releaseSurfaces()
  }

  const panel = new PanelController(
    context.extensionUri,
    null,
    build,
    {
      onSessionExpired: closeTuiTerminals,
      onAccountSwitched: accountSwitched,
      onSignedOut: accountSwitched,
      onSignedIn: signedIn,
      onBootRetry: () => void boot.retry(),
      onShowLog: showLog,
    },
    {
      engineLogDirectory: context.logUri.fsPath,
      noFolderDirectory: vscode.Uri.joinPath(context.globalStorageUri, "no-folder").fsPath,
    },
  )
  panel.register()
  context.subscriptions.push(panel)
  context.subscriptions.push(
    gate.onConfigUpdated(() => {
      if (runtime.enterprise) void refreshManagedLogLevelFrom(() => panel.engineConnection())
    }),
  )
  panelHandle.settle(panel)

  const terminals = tuiTerminals({ context, panel, enterprise })
  runtime.terminals = terminals
  context.subscriptions.push(...tuiCommands(terminals, guard), ...panelCommands(panel))

  const boot = createBoot({
    context,
    build,
    panel,
    initialize: gate.initialize,
    adopt: (state) => {
      runtime.enterprise = state
    },
    settled: signedIn,
  })
  bootHandle.settle(boot)
  return boot
}

export async function deactivate() {
  await ClientAudit.outbox.flush()
  runtime.terminals?.releaseAll()
  releaseSurfaces()
  if (runtime.enterprise) await gate.cleanup()
}
