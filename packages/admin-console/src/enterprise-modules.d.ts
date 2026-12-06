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

declare module "@vindcom/hivemind/console" {
  export const createHiveMindConsole: import("@vindcom/platform-core/enterprise-contracts/hivemind-console").CreateHiveMindConsole
  export const validateHiveMindConsoleEnv: import("@vindcom/platform-core/enterprise-contracts/hivemind-console").ValidateHiveMindConsoleEnv
}

declare module "@vindcom/hivemind/console-server" {
  export const createHiveMindConsoleServer: import("@vindcom/platform-core/enterprise-contracts/hivemind-console-server").CreateHiveMindConsoleServer
}
