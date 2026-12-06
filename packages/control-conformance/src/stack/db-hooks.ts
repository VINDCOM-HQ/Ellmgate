import { loadLocalDbHooks } from "../../../../scripts/local-db/hooks"
import { GATEWAY_ROLE, gatewayRolePassword, postgresAdminUrl } from "./services"
import { CONSOLE_DATABASE, CONSOLE_ROLE, type StackState } from "./state"

export async function localDbHooksFor(repoRoot: string, state: StackState, gatewayDatabase: string): Promise<void> {
  const hooks = await loadLocalDbHooks(repoRoot)
  for (const hook of hooks) {
    await hook.setupLocalDb({
      adminUrl: postgresAdminUrl(state),
      consoleTarget: { role: CONSOLE_ROLE, password: state.secrets.consolePassword, database: CONSOLE_DATABASE },
      gatewayTarget: { role: GATEWAY_ROLE, password: gatewayRolePassword(state), database: gatewayDatabase },
      gatewayEnv: {},
    })
  }
}
