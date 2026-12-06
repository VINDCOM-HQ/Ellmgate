/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_ELLMGATE_WEBUI_APP_NAME?: string
  readonly VITE_ELLMGATE_WEBUI_APP_SHORT_NAME?: string
  readonly VITE_ELLMGATE_WEBUI_APP_DESCRIPTION?: string
  readonly VITE_ELLMGATE_WEBUI_USE_ADMIN_MODEL?: string
  readonly VITE_ELLMGATE_ADMIN_CONSOLE_URL?: string
  readonly VITE_ELLMGATE_SSO_PROVIDER?: string
  readonly VITE_ELLMGATE_SSO_CLIENT_ID?: string
  readonly VITE_ELLMGATE_SSO_TENANT_ID?: string
  readonly VITE_ELLMGATE_SSO_DOMAIN?: string
  readonly VITE_ELLMGATE_SSO_DISCOVERY_URL?: string
  readonly VITE_ELLMGATE_SSO_SCOPES?: string
  readonly VITE_ELLMGATE_REDIRECT_URI?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
