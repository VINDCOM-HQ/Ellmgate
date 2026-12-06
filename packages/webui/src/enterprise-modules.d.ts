declare module "@vindcom/enterprise-core-ee/auth/webui-oidc" {
  const oidc: import("@vindcom/platform-core/enterprise-contracts/webui-oidc").EnterpriseWebuiOidcModule
  export = oidc
}

declare module "@vindcom/webui-enterprise" {
  export const webuiEnterpriseExtension: import("@vindcom/platform-core/enterprise-contracts/webui-extension").WebuiEnterpriseExtension
}
