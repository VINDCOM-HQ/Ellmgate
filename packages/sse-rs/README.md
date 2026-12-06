# ellmgate-sse

The shared Server-Sent Events library for Ellmgate's Rust code: the engine, the gateway, the TUI client and the Enterprise bot host. The parser and the encoders have no dependencies and no I/O; callers feed it bytes and write the frames it encodes. The optional `stream` feature (futures-util and tokio time) adds `with_keepalive`. The TypeScript twin is `@ellmgate-ai/util/sse` (`packages/util/src/sse.ts`). The rules both follow are in [API standards](https://docs.ellmgate.ai), section 13.

## Parser

`Parser::push` takes raw bytes and returns every complete event; `Parser::finish` is called once at the end of the stream. It follows the WHATWG HTML algorithm:

- CR, LF and CRLF end a line, including a CRLF split across two chunks.
- A leading byte order mark is skipped once.
- Lines are decoded as UTF-8 only once they are complete, so a multi-byte character split across chunks decodes intact.
- An empty or missing `event` field means `message`.
- Only frames with at least one `data` line are dispatched; data lines are joined with a line feed and one leading space after the colon is stripped.
- `id` sets the last event id, which every later event carries until it is replaced; an id containing a null is ignored. `retry` is read only when it is all ASCII digits.
- An unterminated frame at the end of the stream is discarded, never dispatched.
- `Limits` caps the pending line and the data of one event. The line cap is checked after every complete line has drained, so many short frames in one chunk never trip it. After a cap is breached the parser refuses all further input.

`is_event_stream` checks a `Content-Type` value by its media type essence. Every consumer checks it before parsing, and none sniffs a body for `data:` lines. A consumer that needs a larger budget passes its own `Limits`: the gateway reads provider streams with a 16 MiB line and event cap (`UPSTREAM_EVENT_BYTES`), because one provider event can carry a whole tool call or a final response object.

## Emitter

- `encode_event(event, id, data)` writes `id`, `event` and one `data` line per line of `data`; an empty name or an id or name with a line break is refused.
- `encode_named(event, data)` writes `event` and `data` with no id (the OpenAI Responses stream); `encode_data(data)` writes only `data` lines (the OpenAI Chat Completions stream and its `[DONE]` marker).
- `encode_retry` and `encode_comment` write the other frame kinds.
- `with_keepalive(frames, interval)` (feature `stream`) interleaves `KEEPALIVE_FRAME` while the stream is idle and ends when the frames end.
- `EventIds` hands out monotonic ids starting after a seed.
- `RETRY_MS` (5 seconds, sent once at open), `KEEPALIVE_INTERVAL` (15 seconds) with `KEEPALIVE_TEXT` and `KEEPALIVE_FRAME` (the `: keepalive` comment), `RESYNC_REQUIRED_EVENT` (`stream.resync_required`) and `STREAM_ERROR_EVENT` (`stream.error`) are the house constants.

Every Rust server writes its streams with these functions: the engine `/api/v1/events` streams (`packages/ellmgate-engine/crates/ellmgate-engine/src/event.rs`), the gateway native, Chat Completions and Responses streams (`packages/gateway/src/routes/sse_frame.rs`, `turn_sse_response` in `src/routes/chat/streaming.rs`) and the Enterprise bot host turn stream. None of them uses axum's SSE encoder.

## Consumers

| Stream                                    | Reader                                               |
| ----------------------------------------- | ---------------------------------------------------- |
| Gateway native turn stream                | engine `src/gateway.rs`                              |
| Console device config stream              | engine `src/config_stream.rs`                        |
| Console sub-agent `task` stream           | gateway `src/admin/task_stream.rs`                   |
| Engine `/api/v1/events` and `/events/all` | TUI `ellmgate-client` `src/client/streams.rs`        |
| Upstream provider chat streams            | gateway `src/providers/upstream_sse.rs`              |
| MCP Streamable HTTP replies               | gateway `src/mcp/json_rpc.rs`, `src/mcp_protocol.rs` |

## Tests

```bash
CARGO_TARGET_DIR=<shared target dir> cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
cargo deny check
```

`tests/parser.rs` covers the WHATWG rules above; `tests/emitter.rs` covers encoding, the house constants and the id sequence.
