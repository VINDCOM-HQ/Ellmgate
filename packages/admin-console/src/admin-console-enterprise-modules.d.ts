declare module "@vindcom/admin-console-enterprise/shadow-ai" {
  export const shadowAiConsole: import("@vindcom/platform-core/enterprise-contracts/shadow-ai").ShadowAiConsoleModule
}

declare module "@vindcom/admin-console-enterprise/siem-export-scheduler" {
  export const siemExportScheduler: import("@vindcom/platform-core/enterprise-contracts/siem-export-scheduler").SiemExportSchedulerModule
}

declare module "@vindcom/admin-console-enterprise/audit-trail" {
  export const auditTrailConsole: import("@vindcom/platform-core/enterprise-contracts/audit-trail").AuditTrailConsoleModule<
    import("drizzle-orm").SQL
  >
}

declare module "@vindcom/admin-console-enterprise/web-threat-feeds" {
  export const createWebThreatFeedsConsole: import("@vindcom/platform-core/enterprise-contracts/web-threat-feeds").WebThreatFeedsConsoleFactory<
    import("@ellmgate-ai/web-categories/node").SafetyNet,
    import("@ellmgate-ai/web-categories/node").CategoryPack
  >
}

declare module "@vindcom/admin-console-enterprise/evaluations" {
  export const createEvaluationsConsole: import("@vindcom/platform-core/enterprise-contracts/evaluations").CreateEvaluationsConsole
}

declare module "@vindcom/admin-console-enterprise/security-policies" {
  export const securityPoliciesConsole: import("@vindcom/platform-core/enterprise-contracts/security-policies").SecurityPoliciesConsoleModule
}

declare module "@vindcom/admin-console-enterprise/observability" {
  export const createObservabilityConsole: import("@vindcom/platform-core/enterprise-contracts/observability-console").CreateObservabilityConsole<
    import("drizzle-orm").SQL
  >
}

declare module "@vindcom/admin-console-enterprise/operational-telemetry" {
  export const operationalTelemetryConsole: import("@vindcom/platform-core/enterprise-contracts/operational-telemetry").OperationalTelemetryConsoleModule
}

declare module "@vindcom/admin-console-enterprise/sealed-field-families" {
  export const sealedFieldFamiliesConsole: import("@vindcom/platform-core/enterprise-contracts/sealed-field-families").SealedFieldFamilies.ConsoleModule
}

declare module "@vindcom/admin-console-enterprise/console-change-history" {
  export const consoleChangeHistory: import("@vindcom/platform-core/enterprise-contracts/console-change-history").ConsoleChangeHistory.Module
}

declare module "@vindcom/admin-console-enterprise/console-change-restore" {
  export const consoleChangeRestore: import("@vindcom/platform-core/enterprise-contracts/console-change-restore").ConsoleChangeRestore.Module
}

declare module "@vindcom/admin-console-enterprise/agent-config-extensions" {
  export const agentConfigExtensions: import("@vindcom/platform-core/enterprise-contracts/agent-config-sections").AgentConfigExtensionsModule
}

declare module "@vindcom/admin-console-enterprise/console-extensions" {
  export const createConsoleExtensions: import("@vindcom/platform-core/enterprise-contracts/console-extensions").CreateConsoleExtensions
  export const validateConsoleExtensionsEnv: import("@vindcom/platform-core/enterprise-contracts/console-extensions").ValidateConsoleExtensionsEnv
}

declare module "@vindcom/admin-console-enterprise/release-catalog" {
  export const enterpriseReleaseCatalog: import("@vindcom/platform-core/version/release-catalog").EnterpriseReleaseCatalog
}
