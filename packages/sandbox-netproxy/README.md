# ellmgate-netproxy

Cross-platform HTTP CONNECT + SOCKS5 allowlisting proxy for Ellmgate's agent
sandboxes.

This is the network half of Ellmgate's sandbox story. The OS-level sandbox
(`bwrap --unshare-net` on Linux, Seatbelt deny network on macOS, AppContainer
on Windows) denies the sandboxed child all direct network access. The child
is configured with `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` environment
variables pointing at this proxy, which runs on the host, enforces an
administrator-defined domain allowlist, and emits a JSON audit event for
every accepted or denied connection attempt.

This design is shared by Claude Code's sandbox-runtime, OpenAI Codex's
sandbox, and the broader "no raw socket, only HTTP CONNECT + SOCKS5" pattern
used by enterprise egress proxies.

## Binary

```
ellmgate-netproxy \
  --http-listen 127.0.0.1:0 \
  --socks-listen 127.0.0.1:0 \
  [--unix-listen /tmp/egress/http.sock] \
  [--unix-socks-listen /tmp/egress/socks.sock] \
  --allow-host api.anthropic.com \
  --allow-host '*.openai.com' \
  --parent-pid 12345 \
  --log-file /var/log/ellmgate/netproxy.jsonl \
  [--web-policy /path/to/web-policy.json | --web-policy-stdin] \
  [--web-policy-only [--upstream-proxy-from-env] [--deny-loopback]]   [--internet-only] \
  [--decisions-stdout] \
  [--deny-log-only]
```

The listener addresses MUST be loopback (`127.0.0.1`, `::1`) or Unix sockets.
A non-loopback bind is rejected at startup with exit code 2.

On successful startup, the proxy prints a single line of JSON to **stderr**
describing the actually-bound addresses (the `:0` placeholder resolves to a
kernel-assigned port, so the parent has to read this to know where to point
its sandboxed child):

```json
{
  "event": "listening",
  "http": "127.0.0.1:44889",
  "socks": "127.0.0.1:44891",
  "unix": "/tmp/egress/http.sock",
  "unixSocks": "/tmp/egress/socks.sock"
}
```

`unix` and `unixSocks` are omitted when no Unix socket listener was asked for.

The lines the engine reads (this announcement on stderr and the decision lines
on stdout, below) are typed in one shared module,
`packages/engine-api-rs/src/netproxy.rs` (`ellmgate_engine_api::netproxy`): the
proxy serialises `NetproxyAnnouncement` and `WebDecision`, and the engine
(`packages/ellmgate-engine/crates/ellmgate-engine/src/sandbox/netproxy.rs`)
deserialises the same types, so neither side matches field names by hand. The
event kinds (`NetproxyEventKind`) and protocols (`NetproxyProto`) of the audit
log come from the same module.

## Allowlist semantics

- `api.example.com` — literal match on that exact host.
- `*.example.com` — suffix match: any subdomain of `example.com`, but **not**
  `example.com` itself. Add both patterns if you want both.
- Case-insensitive.
- IDN (internationalised domain names) normalised to Punycode before match.
- Max 1000 patterns; max 253 chars per pattern.
- Patterns containing NUL, CR, LF, tab, spaces, or non-DNS characters are
  rejected at startup.

### IP literal handling

SOCKS5 requests that name an IPv4 or IPv6 literal (`ATYP_IPV4`, `ATYP_IPV6`)
are refused unless `--allow-ip-literals` is passed, because a host allowlist
cannot be checked against a bare address. Under `--web-policy-only` there is
no host allowlist, so IP literals are accepted and decided by the web access
policy instead (see below).

## Web access policy (`--web-policy`, `--web-policy-stdin`)

`--web-policy <file>` or `--web-policy-stdin` loads the organisation's managed
Web Access policy, the same JSON shape the admin console serves as `webSearch`
in `/api/v1/device/config`:

```json
{
  "enabled": true,
  "mode": "blocklist",
  "blockedDomains": ["facebook.com", "*.tracker.test"],
  "allowedDomains": ["safe.facebook.com"],
  "enforcement": "enforce",
  "blockedCategories": ["adult", "gambling"],
  "categoryPackPath": "/path/to/managed/web-categories/<sha256>.pack",
  "categoryPackSha256": "<sha256>",
  "threatFeedPack": { "sha256": "<sha256>", "entryCount": 1200, "updatedAt": "2026-09-28T00:00:00Z" },
  "threatFeedPackPath": "/path/to/managed/web-categories/<sha256>.pack",
  "threatFeedPackSha256": "<sha256>"
}
```

The category fields are optional. `blockedCategories` holds category ids;
case is normalised and unknown ids are ignored.
`categoryPackPath` with `categoryPackSha256`, and `threatFeedPackPath` with
`threatFeedPackSha256`, name a pack file in the format read by
`packages/web-category-pack`. The engine adds them only for packs it has
already verified in its cache. At startup, before any listener is opened, the
proxy reads each named file (a regular file of at most 16 MiB), checks its
SHA-256 against the given digest and parses it with `Pack::from_bytes`. A path
without a digest, a digest that is not 64 hex characters, a missing file, a
digest mismatch or an invalid pack stops the proxy, like a malformed policy.
Nothing in a pack is executed or followed.

The engine always uses `--web-policy-stdin`: it writes the policy to the
proxy's stdin and closes it, and the proxy reads it before opening any
listener. Nothing is written to disk, so a sandboxed command (which can write
to `$TMPDIR`) has no file it could replace before the proxy reads it. The two
options cannot be combined.

Unknown fields, such as `recordSearchTerms` and `allowLocalServices`, are ignored. `enforcement` defaults to `enforce` when
absent. A file that is not valid JSON, names an unknown `mode` or `enforcement`, lists
more than 50,000 domains, is larger than 4 MiB, or contains a control
character stops the proxy at startup, before any listener is opened.

The decision input is the CONNECT authority host for HTTP (and the absolute
URI host for plain HTTP forward requests) and the DOMAIN (or IP literal) of a
SOCKS5 request. The decision is `decide` from `packages/web-category-pack`
(`src/web_policy.rs`), in this order: an `allowedDomains` match allows; a
`blockedDomains` match denies (detail `policy`); a host equal to or under a
safety net domain skips the categories; an enabled pack category denies
(detail `category`, with the id in `category_id`); a threat feed match denies (detail `threat_feed`,
applied under safety net domains but never to a safety net domain itself);
allowlist mode denies everything else (detail `policy`). Custom domain
matching is identical to `WebSearchPolicy.isBlocked` in
`packages/platform-core/src/schemas/web-search-policy.ts`, pinned by a test
that replays every case in
`packages/platform-core/src/web-search/parity-fixtures/policy-decisions.json`.
The proxy canonicalises the host itself first, so IP literal hosts and
patterns are compared in their canonical form:

- host lowercased, trailing dots stripped, a leading `www.` ignored on both
  the host and the pattern;
- `example.com` matches `example.com` and every subdomain; `*.example.com`
  matches subdomains only;
- an `allowedDomains` match always allows (an exception in blocklist mode);
- blocklist mode denies a host that matches any `blockedDomains` entry;
  allowlist mode denies every host that is not allowed;
- `enabled: false` denies nothing.

Hosts outside the public web always pass the web policy: `localhost`,
`*.localhost`, `*.local`, `*.internal`, and IP literals in loopback, private,
link-local, CGNAT or unique-local ranges. They remain subject to the host
allowlist rules below.

A public IP literal cannot be mapped back to a domain, so it is matched
exactly against the policy entries: in allowlist mode it is denied unless the
literal itself is listed, and in blocklist mode it is allowed unless the
literal itself is listed. IP literals never match a category.

When `blockedCategories` enables a category but no `categoryPackPath` is
given, or a `threatFeedPack` object is present without `threatFeedPackPath`,
the proxy starts and fails closed for that part only: a public host that is
not in `allowedDomains` and not under the safety net (for a threat feed, not
exactly a safety net domain) is denied with detail `categories_unavailable`
or `threat_feed_unavailable`. Custom domains, allowlist mode and the safety
net still decide as usual.

Hosts are looked up leniently: labels with `_` or a leading or trailing
hyphen are kept and every valid parent domain is checked, so
`x_y.blocked.example` is treated as a subdomain of `blocked.example`, including
by the fail-closed check above. While categories or a threat feed are active,
a host that is not an IP address and cannot be read even leniently (such as
`a..b.example`) is denied with detail `unrecognised_host`.

Decisions:

| Verdict      | `enforce`                                                                                                            | `observe`                                                            |
| ------------ | -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| host passes  | tunnelled                                                                                                            | tunnelled                                                            |
| host blocked | `403` with the policy message (HTTP) or reply `0x02` (SOCKS5); audit `connect_denied`, reason `web_policy`, `detail` | tunnelled; audit `connect_would_deny`, reason `web_policy`, `detail` |

The HTTP `403` body is the organisation's denial text, `This organisation's
web access policy does not permit {host}. Do not try to reach it another
way.`, where `{host}` is the normalised host only if it consists of DNS
characters (otherwise `this host`). A category denial adds the category label
after the host (`does not permit {host} (blocked category: Adult content).`),
a threat feed denial adds `(listed by a threat intelligence feed)`, and a
denial because category data is missing says that the category could not be
checked.

### Layering with `--allow-host`

With both `--allow-host` and `--web-policy`, a connection must pass both: the
web policy is checked first, then the sandbox host allowlist, the default
port set, the SOCKS5 IP-literal refusal and the private-address upstream
filter all apply as before. Observe mode only relaxes the web policy layer;
host allowlist denials are still enforced.

`--web-policy-only` (which requires `--web-policy` and rejects `--allow-host`)
is for sandboxes that allow the network but must still apply the web policy.
The host allowlist layer is then open: any host, any port, IP literals
accepted, and upstream connections to private addresses permitted (that
traffic is not public web and the sandbox did not restrict it). Only the web
policy decides. The engine also passes `--max-connection-lifetime-sec 0` in
this mode so long downloads are not cut at five minutes; the 30 second idle
timeout still applies.

Two options apply only in this mode:

- `--deny-loopback` refuses any target that is this machine: `localhost`,
  `*.localhost`, loopback and unspecified addresses (`127.0.0.0/8`, `::1`,
  `0.0.0.0`, `::`, and their IPv4-mapped forms), and any name that resolves
  only to them. The refusal is `403` or SOCKS5 `0x02` with audit reason
  `loopback_not_permitted`. The engine passes it when the operating system
  sandbox confines the command to the proxy and the Web Access policy sets
  `allowLocalServices: false`, so the proxy cannot be used as a relay to a
  local SOCKS or HTTP proxy, `ssh -D`, a browser debugging port or a Docker
  API port that would reach a blocked host. With `allowLocalServices` on (the
  default) the engine leaves it off, because the sandbox then lets the command
  reach local services directly anyway.
- `--upstream-proxy-from-env` chains allowed traffic through the proxy named
  in the proxy's own environment (see Upstream proxy chaining).

## Internet only (`--internet-only`)

`--internet-only` (which rejects `--allow-host`) opens the host allowlist
layer like `--web-policy-only` (any host, any port, IP literals accepted) and
needs no web policy, but forwards only to the public internet. Before it
connects, the proxy refuses every name for this machine (as `--deny-loopback`
does, audit reason `loopback_not_permitted`) and every destination that is not
public: private, link-local, shared (`100.64.0.0/10`), unique local and the
other ranges `ip_filter::filter_public` drops, whether given as a literal or
as a name that resolves there (audit reason `private_ip`). Through an upstream
proxy it checks the resolved answers first and tunnels only to a checked
public address (`upstream::connect_open_egress`, `connect_filtered`,
`http_proxy::open_plain_upstream`). Refusals are `403` or a SOCKS5 error reply.
With `--web-policy-only` as well, the web policy also applies. The engine
passes it, with `--max-connection-lifetime-sec 0`, for a strict sandbox with
the network open whose web access policy does not set `allowLocalServices` to
true, so the command reaches the internet and nothing on this machine or the
local network (`ellmgate-engine` `sandbox/mod.rs` `proxy_keeps_to_internet`).
Tests: `src/internet_only_tests.rs`.

## Decision reporting (`--decisions-stdout`)

With `--decisions-stdout` (which requires a web policy) every web policy
decision that is a denial or a would-deny is also written to the proxy's
stdout as one JSON line:

```json
{ "event": "connect_denied", "host": "www.facebook.com", "reason": "web_policy", "detail": "policy" }
```

`event` is `connect_denied` or `connect_would_deny` and `reason` is always
`web_policy` (the shared `WebDecision` type refuses anything else). `detail` is the
closed `WebDecisionDetail` code `policy`, `category`, `threat_feed`,
`unrecognised_host`, `categories_unavailable` or `threat_feed_unavailable`; a
`category` decision names the category in `categoryId` (for example
`"detail": "category", "categoryId": "adult"`). The audit log records the same
code in `detail` and the category in `category_id`. The engine holds the read
end of that pipe and reports only what arrives there. The sandboxed command
never holds the pipe, so it cannot add, remove or rewrite a decision. The
audit log file stays for people reading it, but the engine never trusts it
for reporting: it usually sits in a directory the sandboxed command can write.

## Upstream proxy chaining (`--upstream-proxy-from-env`)

Behind a mandatory corporate proxy, a proxy that connects directly breaks
`npm`, `pip` and `git`. With `--upstream-proxy-from-env` (web-policy-only mode)
the proxy reads its own environment at startup:

| Traffic                                   | Variables, first usable one wins                       |
| ----------------------------------------- | ------------------------------------------------------ |
| HTTP `CONNECT` and every SOCKS5 `CONNECT` | `https_proxy`, `HTTPS_PROXY`, `all_proxy`, `ALL_PROXY` |
| Plain HTTP forward requests               | `http_proxy`, `HTTP_PROXY`, `all_proxy`, `ALL_PROXY`   |
| Bypass list                               | `no_proxy`, then `NO_PROXY`                            |

Only `http://` upstream proxies (or a bare `host:port`) are supported; a
`socks5://` or `https://` value is skipped. A `user:password@` part (percent
decoded) becomes `Proxy-Authorization: Basic`. Credentials never appear in the
audit log, in stderr or in `Debug` output.

The web policy is decided first; only allowed traffic reaches the upstream.
Tunnels are opened with `CONNECT host:port` to the upstream and must get a
`2xx` reply, otherwise the client gets `502` (audit reason
`upstream_proxy_refused`). Plain HTTP requests are sent to the upstream in
absolute form with the proxy's credentials; the client's own
`Proxy-Authorization` header is always stripped. Hosts in the bypass list and
hosts that name this machine are connected directly. The bypass list accepts
`*`, domain names (with or without a leading `.` or `*.`, matching the domain
and its subdomains), IP addresses and `host:port` entries (the port is
ignored); CIDR ranges are not supported.

The engine passes this option whenever it runs the proxy in web-policy-only
mode, so the proxy inherits the engine's own proxy variables. The host
allowlist mode (`--allow-host`) never chains: it must resolve and filter the
upstream address itself.

## Protocols

### HTTP/1.1

- `CONNECT host:port` — tunnel for HTTPS. The most common mode.
- `GET`/`POST` with an absolute URI (classic forward-proxy). Body streamed,
  hop-by-hop headers stripped.
- Port restriction: only 80, 443, 8080 and 8443 by default, plus up to 16
  `--allow-port` additions. This is intentional: we don't want an
  allowlisted hostname to be weaponised into exfiltrating via port 22 or 25.
  The restriction is lifted under `--web-policy-only`.

### SOCKS5 (RFC 1928)

- No-auth handshake (method 0x00) only.
- `CONNECT` command (0x01) only. `BIND` (0x02) and `UDP ASSOCIATE` (0x03) are
  rejected with 0x07 "command not supported".
- Address types: IPv4, IPv6, DOMAIN.
- After any refusal (method 0xFF, or reply 0x02, 0x04, 0x07, 0x08) it half-closes
  its side and discards whatever the client already sent (up to 64 KiB, for at
  most 500 ms) before closing (`close_rejected_client` in
  `src/socks5_proxy.rs`). Closing with unread bytes would send a TCP reset, and
  on Windows a reset throws away the refusal reply before the client reads it.
- No UDP at all.
- Served on TCP loopback and, with `--unix-socks-listen`, on a unix socket.

### Unix domain sockets (Linux/macOS)

- Optional. `--unix-listen <path>` serves the HTTP proxy and
  `--unix-socks-listen <path>` serves SOCKS5 on filesystem sockets, with the
  same protocol, policy and audit trail as the TCP listeners (the audit
  `accept` event carries `peer: "unix:<path>"`). The two paths must differ.
- Both are bound before the `listening` line is printed, and a failure to bind
  or to set the mode stops the proxy (exit code `3`). The engine checks that the
  `listening` line names the paths it asked for and refuses the command
  otherwise.
- Each socket is created with mode `0o600` (owner read and write only) and
  removed on shutdown. A stale file at the path is unlinked before bind; the
  engine puts both sockets in a fresh directory of mode `0o700`.

### Linux namespace bridge (`sandbox-shim`)

On Linux the engine confines a sandboxed command to the proxy by running it in
its own network namespace (bubblewrap `--unshare-net`, firejail `--net=none`),
where the only interface is loopback. The proxy stays on the host and listens
on the two unix sockets above; their directory is bind-mounted read-only into
the sandbox. Inside the namespace the command is started by this binary's
bridge mode:

```
ellmgate-netproxy sandbox-shim \
  --forward <http port>=<dir>/http.sock \
  --forward <socks port>=<dir>/socks.sock \
  -- /bin/sh -c '<command>'
```

The bridge:

1. checks that the namespace has no route off the machine: a UDP route lookup
   to `192.0.2.1` and `2001:db8::1` must fail, and `/proc/self/net/route` and
   `/proc/self/net/ipv6_route` must list no device other than `lo`;
2. checks that every `--forward` socket exists and is a socket;
3. binds `127.0.0.1:<port>` inside the namespace for each `--forward` and
   relays each connection, byte for byte, to its unix socket;
4. runs the command, forwards `SIGTERM` and `SIGINT` to it, and exits with its
   status (`128 + signal` when it was killed by a signal).

If step 1, 2 or 3 fails the command is never started and the bridge exits
`125` with `ellmgate egress bridge: refusing to run the command because network
confinement could not be established: <reason>` on stderr. Step 1 is what
makes a sandbox that silently did not isolate the network fail closed; for
example firejail inside a container that does not set `container=...` prints
`an existing sandbox was detected` and runs the command with the host network.
Usage errors exit `2`. The ports are the ones the host proxy was given, so the
child's `HTTP_PROXY`, `HTTPS_PROXY` and `ALL_PROXY` are the same strings as on
macOS.

## Deny-log-only mode

`--deny-log-only` disables blocking. Every request is forwarded; the audit
log still records whether it _would_ have been denied. This is for observing
agent behaviour before turning on enforcement — not a production mode.

## Audit log

JSON-lines to the file supplied via `--log-file`, and duplicated to stderr
when `RUST_LOG=ellmgate_netproxy=info` (the default). One event per line:

| `event`              | Emitted when                                                                                  |
| -------------------- | --------------------------------------------------------------------------------------------- |
| `listening`          | All listeners bound, printed to stderr on startup                                             |
| `accept`             | A new connection is accepted on any listener                                                  |
| `accept_dropped`     | A connection was dropped by the connection cap or accept rate limit (`reason: "rate_or_cap"`) |
| `connect_allowed`    | An HTTP/SOCKS5 CONNECT-style request was permitted                                            |
| `connect_denied`     | A request was denied (allowlist, port, command, or `reason: "web_policy"`)                    |
| `connect_would_deny` | Observe mode: the web policy would have denied the request (`reason: "web_policy"`)           |
| `error`              | An upstream failure (connect timeout, malformed request)                                      |
| `shutdown`           | The proxy is shutting down (signal, parent died, etc.)                                        |

Each record carries `ts` (RFC 3339 UTC) and `event`, and only the fields that
apply: `host`, `port`, `proto` (`http` or `socks5`), `client_id`, `reason`,
`peer` (the accepting listener's peer), `detail` (web policy decisions) and,
on `listening`, the bound addresses of the announcement.

The event record never contains: request bodies, URI path/query, HTTP
headers, or SOCKS5 auth material. Only host, port, protocol, client
sequence number, and a short reason code.

## Lifecycle

- Monitors `--parent-pid` every 1s. When the parent is gone
  (`kill(pid, 0)` returns `ESRCH` on Unix, or `OpenProcess` fails on
  Windows), the proxy logs a `shutdown` event and exits `0`.
- Also handles `SIGTERM` / `SIGINT` (Unix) and `Ctrl+C` events (Windows).
- 30s idle timeout on tunnelled connections.
- 10s TCP connect timeout to upstream.

## Building

```
cd packages/sandbox-netproxy
cargo build --release
cargo test
cargo clippy --all-targets -- -D warnings
```

The release binary is `target/release/ellmgate-netproxy` (or `.exe` on
Windows). `ellmgate-netproxy --version` prints `ellmgate-netproxy <version>`
with the Ellmgate product version from `packages/product-version-rs`
(`release/version.json`, or `ELLMGATE_VERSION` for a stamped build), the same
version the engine and TUI report.

## Security invariants

- Listeners bind only to loopback or Unix sockets (validated at startup).
- No TLS termination — CONNECT is an opaque byte pipe to the upstream.
  Allowlist enforcement is by SNI/Host name only.
- No response body inspection.
- All CLI args validated before any listener is opened.
- No user-supplied value is echoed in error responses (CRLF defence). The
  one exception is the web policy `403`, which names the normalised host
  only when it is made of DNS characters.
- Deny by default: if allowlist parsing fails, the proxy exits with code 2
  and no listener is ever opened.
- Client connections are logged with an opaque monotonic ID, never with
  the client port, to avoid hot-linking audit events to internal socket
  state.

## Known limitations

- **SNI inspection is out of scope.** This proxy treats HTTPS (CONNECT) as
  a byte tunnel. We validate the `CONNECT Host:port` authority against the
  allowlist, but do not parse the inner TLS ClientHello. A compromised
  client could in principle send a valid CONNECT for `allowed.example.com`
  and then speak a different SNI to the upstream. OS-level network
  confinement in the sandbox means this re-route can't exfiltrate anywhere
  else, but be aware of the boundary.
- **No HTTP/2 or HTTP/3 forward proxy.** Agents talk HTTP/1.1 to the
  proxy; the upstream they tunnel to can be whatever it likes.
- **Upstream chaining is web-policy-only.** With `--allow-host` the proxy
  connects directly, because its private-address filter needs to see the
  resolved address.
- **Relays not on this machine's loopback.** `--deny-loopback` covers
  loopback and unspecified addresses only. A relay listening on this
  machine's LAN address, or on another host, is an ordinary private address
  and is reachable through the proxy.
- **The web policy sees names, not content.** It decides on the CONNECT or
  SOCKS5 target name. A client that resolves names itself and connects by IP
  is judged on the literal (see above), and a client that sends a different
  TLS SNI inside an allowed tunnel still reaches the allowed host's address.
  DNS lookups do not pass through this proxy, so DNS remains an
  exfiltration channel.
