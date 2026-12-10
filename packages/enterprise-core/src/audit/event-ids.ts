export const EVENT_IDS = {
  auth: {
    login_success: 1000,
    login_failure: 1001,
    token_refresh: 1002,
    token_refresh_failure: 1003,
    logout: 1004,
    upn_hostname_mismatch: 1005,
  },
  tool_call: {
    allowed: 2000,
    denied: 2001,
    ask_approved: 2002,
    ask_rejected: 2003,
    executed: 2004,
    repeated_block: 2005,
    elevated_refused: 2006,
    elevated_session: 2007,
  },
  config: {
    config_loaded: 3000,
    config_updated: 3001,
    config_error: 3002,
    policy_applied: 3003,
    integrity_failure: 3004,
  },
  session: {
    created: 4000,
    completed: 4001,
    error: 4002,
    compacted: 4003,
    shared: 4004,
  },
  model_access: {
    model_used: 5000,
    model_denied: 5001,
    provider_error: 5002,
  },
  usage: {
    report_received: 7000,
    limit_exceeded: 7001,
    limit_created: 7002,
    limit_updated: 7003,
    limit_removed: 7004,
  },
  credential: {
    key_derived: 8000,
    key_stored: 8001,
    encrypt: 8010,
    decrypt: 8011,
    decrypt_failed: 8012,
    redacted: 8020,
  },
  security: {
    secret_detected: 9000,
    secret_redacted: 9001,
    injection_detected: 9002,
    injection_blocked: 9003,
    vulnerability_detected: 9004,
    vulnerability_blocked: 9005,
    canary_leaked: 9006,
    policy_violation: 9007,
    term_masked: 9008,
    pci_detected: 9009,
    pci_redacted: 9010,
    pii_detected: 9011,
    pii_redacted: 9012,
  },
  advisor: {
    passed: 9100,
    intervention: 9101,
    fail_closed: 9102,
    provider_error: 9103,
  },
} as const

export type EventCategory = keyof typeof EVENT_IDS
export type EventAction<C extends EventCategory> = keyof (typeof EVENT_IDS)[C]

export const EVENT_SEVERITY = {
  auth: {
    login_success: "Information",
    login_failure: "Warning",
    token_refresh: "Information",
    token_refresh_failure: "Warning",
    logout: "Information",
    upn_hostname_mismatch: "Warning",
  },
  tool_call: {
    allowed: "Information",
    denied: "Warning",
    ask_approved: "Information",
    ask_rejected: "Warning",
    executed: "Information",
    repeated_block: "Warning",
    elevated_refused: "Warning",
    elevated_session: "Warning",
  },
  config: {
    config_loaded: "Information",
    config_updated: "Information",
    config_error: "Error",
    policy_applied: "Information",
    integrity_failure: "Error",
  },
  session: {
    created: "Information",
    completed: "Information",
    error: "Error",
    compacted: "Information",
    shared: "Information",
  },
  model_access: {
    model_used: "Information",
    model_denied: "Warning",
    provider_error: "Error",
  },
  usage: {
    report_received: "Information",
    limit_exceeded: "Warning",
    limit_created: "Information",
    limit_updated: "Information",
    limit_removed: "Information",
  },
  credential: {
    key_derived: "Information",
    key_stored: "Information",
    encrypt: "Information",
    decrypt: "Information",
    decrypt_failed: "Error",
    redacted: "Information",
  },
  security: {
    secret_detected: "Warning",
    secret_redacted: "Information",
    injection_detected: "Warning",
    injection_blocked: "Warning",
    vulnerability_detected: "Warning",
    vulnerability_blocked: "Warning",
    canary_leaked: "Error",
    policy_violation: "Warning",
    term_masked: "Information",
    pci_detected: "Warning",
    pci_redacted: "Information",
    pii_detected: "Warning",
    pii_redacted: "Information",
  },
  advisor: {
    passed: "Information",
    intervention: "Warning",
    fail_closed: "Warning",
    provider_error: "Error",
  },
} as const

export type EventSeverity = "Information" | "Warning" | "Error"

export function resolveEventSeverity(category: EventCategory, action: string): EventSeverity {
  const categoryMap = EVENT_SEVERITY[category]
  if (!categoryMap) return "Information"
  return (categoryMap as Record<string, EventSeverity>)[action] ?? "Information"
}
