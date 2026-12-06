export * from "./generated/types.gen.js"
export * from "./generated/contract.gen.js"
export {
  CLIENT_HEADER,
  DEFAULT_CLIENT,
  EngineApi,
  EngineClientIdentity,
  EngineClientType,
  WORKSPACE_HEADER,
  clientHeaderValue,
  connectEngine,
  engineHeaders,
  workspaceHeaderValue,
  type ConnectEngineOptions,
} from "./engine-client.js"
export { HANDSHAKE_CODES, HANDSHAKE_REFUSAL_STATUS, isHandshakeCode, type HandshakeCode } from "./handshake.js"
export {
  UNEXPECTED_REPLY_TEXT,
  UPDATE_ELLMGATE_TEXT,
  UPDATE_EXTENSION_TEXT,
  checkEngineCompatibility,
  compatibilityOf,
  engineRefusalOf,
  renderEngineRefusal,
  type EngineCompatibility,
  type EngineRefusal,
  type EngineRefusalCode,
} from "./engine-refusal.js"
export {
  POLICY_REFUSAL_TEXT,
  REFUSAL_TEXT_LIMIT,
  TURN_REFUSAL_FALLBACK_TEXT,
  isPolicyRefusalCode,
  plainRefusalText,
  policyRefusalText,
  renderTurnRefusal,
  toolRefusalOf,
  type PolicyRefusalCode,
  type ToolFailureCode,
  type ToolFailureFields,
  type ToolRefusal,
  type ToolRefusalKind,
} from "./refusal-text.js"
export {
  ClientHeaderValue,
  EngineErrorBody,
  EngineErrorResponse,
  MAX_REPLY_BYTES,
  engineErrorOf,
  engineHttpRequest,
  parseEngineJson,
  type EngineEndpoint,
  type EngineHttpRequest,
} from "./engine-http.js"
export { IDEMPOTENCY_KEY_HEADER, REQUEST_ID_HEADER, idempotencyKey, isUuidV7, uuidV7 } from "./request-id.js"
export { compareTimestamps, timestampMillis, timestampOf } from "./timestamp.js"
export {
  ENGINE_PASSWORD_BYTES,
  ENGINE_PASSWORD_ENV,
  ENGINE_UNIX_ANNOUNCE_PREFIX,
  ENGINE_USERNAME,
  ENGINE_USERNAME_ENV,
  engineLaunchEnv,
  engineListeningPort,
  engineLoopbackUrl,
  engineTcpArguments,
} from "./engine-launch.js"
