# ellmgate-gateway-api

Serde types for the gateway native API (`/api/v1/*` on the gateway), shared by the gateway, the Ellmgate engine and, through generated Zod, the WebUI. This crate is the source of truth for the contract: the frozen OpenAPI 3.1 document `contract/openapi.v1.json` is generated from it, and the Zod module `packages/platform-core/src/gateway-api/schemas.gen.ts` is generated from that document. Design: [Gateway native API](https://docs.ellmgate.ai).

## Layout

| Module             | Content                                                                                                                                                                                                                                                                       |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `turn`             | `TurnRequest` (the body of `POST /api/v1/sessions/{sessionId}/turns`), its messages, tools, attachments and effort, `RetryTurnRequest`, `EditTurnRequest`                                                                                                                     |
| `approvals`        | The gateway tool approval events `ToolApprovalRequested` and `ToolApprovalResolved` (closed `ToolApprovalOutcome`) and the decision body `ToolApprovalDecision` (`allow_once`, `allow_always`, `deny`) of `POST /api/v1/sessions/{sessionId}/approvals/{approvalId}/decision` |
| `turn_events`      | `TurnEvent`, one variant per native SSE event name, its payloads, `TurnEvent::NAMES`, `TurnEvent::TERMINAL_NAMES`, `TurnEvent::NOTICE_SUFFIX` and `is_notice`, `TurnEvent::decode` (frame to event) and `TurnEvent::data_json`                                                |
| `sessions`         | Session summaries (with `policyHold`), the organisation policy hold `PolicyHold` and its closed `PolicyHoldReason` (also on `TurnFinished`), messages with attachments and tool events, the session update bodies, summarise                                                                                                                                                                            |
| `folders`          | Folders                                                                                                                                                                                                                                                                       |
| `providers`        | `ChatProvider` and `ProviderAuthType` (`api_key` or `local`), the items of the model picker list at `GET /api/v1/providers`                                                                                                                                                   |
| `personas`         | The selectable persona list                                                                                                                                                                                                                                                   |
| `catalogue`        | Managed skills, managed commands and declarative plugins (list and execute)                                                                                                                                                                                                   |
| `sealed_content`   | The sealed content report, purge and title reseal                                                                                                                                                                                                                             |
| `integration_keys` | Integration key self rotation                                                                                                                                                                                                                                                 |
| `mcp`              | MCP inventory (query and payload), tool call, per-user connections and disconnect, per-user authorisation start and status                                                                                                                                                    |
| `share`            | Session sharing: grants and purpose, the share and its view, the audience query and the audience picker reply                                                                                                                                                                 |
| `web`              | Web search and fetch bodies and replies, and the client-reported web events                                                                                                                                                                                                   |
| `client_events`    | The WebUI client diagnostic events: `ClientEventsRequest`, `ClientEvent` with its closed `ClientEventCode` and its `ClientEventRoute` template (shape only, `CLIENT_EVENT_ROUTE_PATTERN`; the allow-list is `COMMUNITY_CLIENT_EVENT_ROUTES` plus the edition's routes in the gateway), and `ClientEventsAccepted`                                                                                                                 |
| `wiki`             | The Enterprise wiki section list and its query, the wiki retrieval and its query, and session memory consent                                                                                                                                                                  |
| `routes`           | The route catalogue: method, path, operation id, request schema and reply kind for every route this crate types                                                                                                                                                               |
| `openapi`          | Builds the OpenAPI document (feature `schema`, which adds `schemars`)                                                                                                                                                                                                         |

## Rules the types encode

- Request bodies and query types reject unknown fields (`deny_unknown_fields`). Replies and turn event payloads accept unknown fields, so a client keeps reading a newer gateway of the same API version. `WikiSectionList`, `WikiSectionSummary`, `WikiRetrieval` and `WikiRetrievedSection` are the exception: the Enterprise gateway decodes the Enterprise wiki service's reply with them and the engine's wiki search tool reads the retrieval, so they stay strict. A retrieved section's `classification` and `maturity` are closed enums (`WikiClassification`, `WikiMaturity`).
- Query types (`McpInventoryQuery`, `ShareAudienceQuery`, `WikiSectionsQuery`, `WikiRetrievalQuery`) are registered in `openapi::QUERY_SCHEMAS` and come out as `in: query` parameters on their operation, not as component schemas. Path parameters are UUIDs except `mcp_server_id`.
- Request schemas are generated with the deserialise contract and reply schemas with the serialise contract, so an optional request field is optional and a nullable reply field is required and `null` when empty. A definition shared by both must come out the same, or generation fails.
- Field names follow the current wire: snake_case on the session, message and turn bodies, camelCase on the provider list, integration key, rate limit, MCP, share, web and wiki fields.
- `TurnEvent::decode` refuses an unknown event name or a payload that does not match its schema. The engine and the WebUI both turn that refusal into a visible protocol error instead of dropping the frame, except for a notice.
- A notice is an event whose name ends in `TurnEvent::NOTICE_SUFFIX` (`.warned`, also the contract's `x-ellmgate-turn-notice-suffix`); `TurnEvent::is_notice` applies the rule. A notice is never terminal and never a failure, so a client skips a notice it cannot read and keeps reading the turn. `turn.budget.warned` (`BudgetWarned`: closed `BudgetScope`, `BudgetPeriod`, `BudgetLimitKind` and `periodStart`) is the soft budget notice.
- Native send, edit and retry requests can opt into a reply identifier with `Accept: text/event-stream; assistant-message-id=1`. When the final assistant reply is committed, `turn.finished` can include its UUID in `assistantMessageId`. A failed, withheld or explicitly filtered reply carries no identifier. Reuse the same negotiation when retrying an idempotency key.
- `TurnEvent::TERMINAL_NAMES` (`turn.finished`, `turn.failed`) are the terminal events. A turn stream that ends without one is an error on both clients.
- The engine and the gateway depend on the crate without the `schema` feature; only the contract tests and the document generator compile `schemars`.

## Regenerating

```bash
cd packages/gateway-api-rs && ELLMGATE_WRITE_GATEWAY_OPENAPI=1 cargo test --test contract
bun run packages/platform-core/scripts/gateway-api-zod.ts
```

## Tests

- `tests/contract.rs`: the frozen document equals the generated one; every route names a registered schema in the right direction; request and reply definitions never disagree; every component schema is reachable from a route; the `TurnEvent` schema lists exactly `TurnEvent::NAMES`; notices are named by the `.warned` suffix and the contract names it; every fixture in `contract/fixtures` survives a decode and encode unchanged; unknown events and malformed payloads are refused; request bodies refuse unknown fields; a provider refuses the model catalogue passthrough fields and an unknown auth type; the provider, persona and MCP credential lists answer an array of their items.
- `tests/mcp_vocabulary.rs`: the field lists and enum values in `packages/sdk/contract/mcp-gateway-endpoints.contract.json` and `mcp-user-credentials.contract.json` equal the crate's MCP schemas.
- `tests/client_events.rs`: a client event refuses unknown and free-text fields, a code outside its closed set, a route that is not a template (a query string, an id, a digit, an uppercase letter, an empty segment, over 64 characters); the Community routes name no Enterprise page; the frozen document carries the route shape and no route list; a request id that is not a UUID and an occurrence that is not a timestamp.
- `tests/wiki.rs`: the consent body refuses browser-supplied identity; the section list stays strict.
- `packages/gateway/src/routes/native_route_catalogue_tests.rs`: the `/api/v1/*` routes the gateway router registers are exactly `routes::ROUTES`.
- `packages/platform-core/src/gateway-api/schemas.gen.test.ts`: the generated Zod is current and accepts every fixture.
- `packages/ellmgate-engine/crates/ellmgate-engine/src/gateway_tests.rs`: every turn event fixture maps to an engine event.

```bash
CARGO_TARGET_DIR=<shared target dir> cargo test
cargo clippy --all-targets -- -D warnings
```
