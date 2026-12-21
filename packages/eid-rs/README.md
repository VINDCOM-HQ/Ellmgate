# ellmgate-eid

EID1 record identifiers for the Ellmgate engine and its clients (how the engine validates them: [Identifier validation](../ellmgate-engine/README.md#identifier-validation)).

```
<tag>_<body>
tag  = sn mg bk ap qn cp tm tc tr
body = 26 lowercase Crockford base32 characters (0123456789abcdefghjkmnpqrstvwxyz)
       50 bits unix milliseconds | 15 bits sequence | 65 bits CSPRNG random
```

| Kind          | Tag  |
| ------------- | ---- |
| session       | `sn` |
| message       | `mg` |
| block         | `bk` |
| approval      | `ap` |
| question      | `qn` |
| checkpoint    | `cp` |
| terminal      | `tm` |
| toolCall      | `tc` |
| triggerResult | `tr` |

- `mint(kind)` / `mint_string(kind)` use one process-wide logical clock, so ids sort in mint order within a process even when the wall clock goes backwards; sequence overflow carries into the next millisecond.
- `Eid::parse`, `Eid::parse_kind`, `is_eid` and `eid_time_ms` validate and decode. Uppercase, foreign tags, the old `ses_`/`msg_` shapes and any length other than 29 are rejected.
- `EidClock` and `compose` are public for deterministic tests.
- Feature `serde` serialises `Eid` as its string form.

The TypeScript implementation is `packages/util/src/eid.ts` (`@ellmgate-ai/util/eid`). Both suites read the shared vectors in `vectors.json`; any change to the format must update the vectors and pass both:

```bash
cd packages/eid-rs && cargo test --all-features
cd packages/util && bun test --isolate src/eid.test.ts
```
