declare module "@vindcom/enterprise-core-ee/auth/oidc-login" {
  export const EnterpriseOidcLogin: import("@vindcom/platform-core/enterprise-contracts/oidc-login").EnterpriseOidcLoginContract
}

declare module "@vindcom/enterprise-core-ee/security/scanner-suite" {
  export const EnterpriseScanners: import("@vindcom/platform-core/enterprise-contracts/scanner-suite").EnterpriseScannerSuite
}

declare module "@vindcom/enterprise-core-ee/observability/siem-export-engine" {
  const engine: import("@vindcom/platform-core/enterprise-contracts/observability").SiemExportEngineModule
  export = engine
}

declare module "@vindcom/gateway-request-log/console" {
  export const gatewayRequestLogConsole: import("@vindcom/platform-core/enterprise-contracts/gateway-request-log").GatewayRequestLogConsoleModule
}


