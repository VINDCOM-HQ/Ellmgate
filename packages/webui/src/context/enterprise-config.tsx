import { createContext, useContext, type Accessor } from "solid-js"
import { createStore } from "solid-js/store"
import type { TokenSet } from "@/utils/oidc"

export interface EnterpriseTenant {
  id: string
  name: string
  configTtlHours?: number
  agentIdleTimeoutMinutes?: number
  agentAbsoluteTimeoutHours?: number
  idpDirectoryId?: string
  entraDirectoryId?: string
  idpType?: string
}

export interface EnterpriseUser {
  id: string
  email: string
  displayName: string
  enabled: boolean
  roles: Array<{ id: string; name: string }>
}

export interface EnterpriseBranding {
  appName?: string
  windowTitle?: string
  logoLight?: string | null
  logoDark?: string | null
  favicon?: string | null
  theme?: Record<string, string> | null
  customCss?: string | null
}

export interface EnterpriseConfigState {
  adminConsoleUrl: string
  tokens: TokenSet
  tenant: EnterpriseTenant
  user: EnterpriseUser
  branding: EnterpriseBranding
  configVersion: string
  config: Record<string, unknown>
}

export interface EnterpriseConfigContextValue {
  state: EnterpriseConfigState
  isEnterprise: Accessor<boolean>
  updateTokens: (tokens: TokenSet) => void
  updateConfig: (data: {
    branding?: EnterpriseBranding
    config?: Record<string, unknown>
    configVersion?: string
  }) => void
  updateBranding: (branding: EnterpriseBranding) => void
}

const EnterpriseConfigContext = createContext<EnterpriseConfigContextValue>()

export function createEnterpriseConfigStore(initial: EnterpriseConfigState): EnterpriseConfigContextValue {
  const [state, setState] = createStore<EnterpriseConfigState>(initial)

  return {
    state,
    isEnterprise: () => true,
    updateTokens: (tokens: TokenSet) => {
      setState("tokens", tokens)
    },
    updateConfig: (data) => {
      if (data.branding) setState("branding", data.branding)
      if (data.config) setState("config", data.config)
      if (data.configVersion) setState("configVersion", data.configVersion)
    },
    updateBranding: (branding: EnterpriseBranding) => {
      setState("branding", branding)
    },
  }
}

export { EnterpriseConfigContext }

export function useEnterpriseConfig(): EnterpriseConfigContextValue | undefined {
  return useContext(EnterpriseConfigContext)
}
