# ellmgate-declarative

The one declarative plugin executor for Ellmgate's Rust code. The engine (local execution for the TUI, Desktop and VS Code when no Gateway is configured) and the gateway (WebUI turns and `POST /api/v1/declarative-plugins/{pluginName}/calls`) both run plugin tools through this crate. The format is specified in [Declarative plugin format](https://docs.ellmgate.ai); the TypeScript reference interpreter is `packages/platform-core/src/plugins/declarative/`.

The crate does no network I/O of its own. Each host supplies the transport through the `HttpExecutor` trait, so egress stays with the host's proxy, trust store and DNS pinning rules.

## Modules

| Module       | What it does                                                                                                                                                             |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `manifest`   | The typed manifest: `Manifest`, `Tool` with `ToolKind::Request`, `Steps` or `Transform`, `HttpRequest` with a `Method` enum, `Auth`, `RetryPolicy`, `InputParam`.        |
| `validate`   | `parse_manifest` turns a JSON manifest into the typed `Manifest`, or returns every rule it breaks (identifiers, lengths, counts, timeout and retry limits, auth fields). |
| `template`   | The substitution-only `{{ path \| filter }}` grammar with contextual encoding for text, URL and header positions.                                                        |
| `input`      | Compiles the tool input map to the JSON Schema the model sees, and validates and coerces call arguments.                                                                 |
| `request`    | Renders a request: URL, query, headers, declarative auth and the JSON body. Header names are matched case-insensitively, so auth replaces a same-named template header.  |
| `fields`     | `ResponseHeaders`: response field lines combined per RFC 9110 sections 5.2 and 5.3.                                                                                      |
| `response`   | `RawResponse` (what a transport returns) to `UpstreamResponse`, and the `whenOk` / `whenError` mapping.                                                                  |
| `retry`      | The retry rule: which methods may retry, attempts, backoff and `Retry-After`, and the per-call idempotency key.                                                          |
| `host_guard` | The Rust SSRF guard: `blocked_ip`, `check_host` (allowlist, scheme, credentials, fragments, private literals) and `screen_addresses` for resolved answers.               |
| `execute`    | `execute_tool`: validates arguments, checks the host before every step, enforces the size and time limits, runs the retry loop and threads step results.                 |
| `catalog`    | `Catalog`: resolved plugins to wire-named tools (`<plugin>_<tool>`), with ambiguous wire names dropped, and `call` for a tool by wire name.                              |

## Response headers

A transport hands back every field line it received, in order, as `RawResponse::field_lines`. `ResponseHeaders::from_field_lines` lowercases each name, trims each value and joins repeated lines with `, ` in the order they arrived (RFC 9110 section 5.3), skipping empty members. `Set-Cookie` cannot be combined this way (RFC 9110 section 5.3, RFC 6265 section 3), so it is left out of the response a template sees. The combined headers feed the `Retry-After` lookup, `response.headers.*` and `steps.<id>.headers.*`.

## Limits

| Limit                        | Value                                                                                       |
| ---------------------------- | ------------------------------------------------------------------------------------------- |
| Request body                 | 2 MiB (`MAX_REQUEST_BYTES`)                                                                 |
| URL, one header name + value | 16 KiB each                                                                                 |
| Response body                | 8 MiB (`MAX_RESPONSE_BYTES`); the transport stops reading past it                           |
| Timeout                      | 30 seconds by default, `timeoutMs` capped at 120 seconds; the whole exchange runs inside it |
| Retry                        | 1 to 5 attempts, backoff capped at 10 seconds, `Retry-After` honoured up to one hour        |

## Hosts

| Host    | Transport                                                                                                            | Catalog source                                                           |
| ------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Engine  | `EngineTransport` in `packages/ellmgate-engine/crates/ellmgate-engine/src/declarative/transport.rs`                  | `declarativePlugins` in signed managed config (`declarative/plugins.rs`) |
| Gateway | `ReqwestExecutor` in `packages/gateway/src/declarative/reqwest_executor.rs`, DNS pinning in `declarative/resolve.rs` | the console's resolved plugins (`declarative/registry.rs`)               |

## Tests

`cargo test --locked` runs the unit tests and the shared conformance fixtures in `packages/platform-core/src/plugins/declarative/conformance/fixtures.json`, the same file the TypeScript reference runs.
