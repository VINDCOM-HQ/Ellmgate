import { createContext, useContext, type ParentProps } from "solid-js"
import { useEnterpriseConfig } from "@/context/enterprise-config"

export interface EnterpriseBrandingData {
  appName: string | null
  orgName: string | null
  windowTitle: string | null
  logoLight: string | null
  logoDark: string | null
  favicon: string | null
  theme: Record<string, string> | null
  customCss: string | null
}

const DEFAULT_BRANDING: EnterpriseBrandingData = {
  appName: "Ellmgate",
  orgName: null,
  windowTitle: "Ellmgate",
  logoLight: null,
  logoDark: null,
  favicon: null,
  theme: null,
  customCss: null,
}

interface EnterpriseBrandingContextValue {
  branding: () => EnterpriseBrandingData
  isEnterprise: () => boolean
}

const EnterpriseBrandingContext = createContext<EnterpriseBrandingContextValue>()

export function EnterpriseBrandingProvider(props: ParentProps) {
  const enterpriseConfig = useEnterpriseConfig()

  const value: EnterpriseBrandingContextValue = {
    branding: () => DEFAULT_BRANDING,
    isEnterprise: () => !!enterpriseConfig?.isEnterprise(),
  }

  return <EnterpriseBrandingContext.Provider value={value}>{props.children}</EnterpriseBrandingContext.Provider>
}

export function useEnterpriseBranding() {
  return useContext(EnterpriseBrandingContext)
}
