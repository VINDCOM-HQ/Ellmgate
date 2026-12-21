const USAGE_DOCS_PAGE = "https://docs.ellmgate.ai/admin-console/usage-and-limits/"

export const USAGE_DOCS = {
  page: USAGE_DOCS_PAGE,
  analytics: `${USAGE_DOCS_PAGE}#usage-analytics`,
  tokenLimits: `${USAGE_DOCS_PAGE}#token-limits`,
  gatewayBudgets: `${USAGE_DOCS_PAGE}#gateway-budgets`,
  softBudgets: `${USAGE_DOCS_PAGE}#soft-budgets`,
} as const

export const USAGE_LIMITS_READ_ONLY = "Read only. Changing limits and budgets needs the Manage usage limits permission."
