declare module "@vindcom/admin-console-ui-enterprise/views/extensions" {
  export const extensionViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/security" {
  export const securityViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/security-views").SecurityViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/observability" {
  export const observabilityViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/observability-views").ObservabilityViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/evaluations" {
  export const evaluationsViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/evaluations-views").EvaluationsViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/bot-hosts" {
  export const botHostViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/bot-host-views").BotHostViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/shadow-ai" {
  export const shadowAiViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/shadow-ai-views").ShadowAiViewPropsMap
  >
}

declare module "@vindcom/admin-console-ui-enterprise/views/console-changes" {
  export const consoleChangeViews: import("@vindcom/platform-core/enterprise-contracts/console-views").ConsoleViewRegistry<
    import("@vindcom/platform-core/enterprise-contracts/console-change-views").ConsoleChangeViewPropsMap
  >
}
