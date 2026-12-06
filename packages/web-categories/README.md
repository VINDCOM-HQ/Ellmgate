# @ellmgate-ai/web-categories

Ellmgate's web category data: a hashed, binary category pack that every enforcement point (gateway, engine, netproxy, admin console) can load, the build that produces it from pinned upstream lists and Ellmgate curation, and the TypeScript reader and writer for the pack format. The Rust reader and policy decision helpers live in [`packages/web-category-pack`](../web-category-pack).

Design and contract: [the Ellmgate documentation](https://docs.ellmgate.ai).

## How it works

```mermaid
flowchart LR
  subgraph pinned["Pinned inputs (sources.lock.json)"]
    SW["ShadowWhisperer lists (Unlicense)"]
    SI["Sinfonietta hostfiles (MIT)"]
    PSL["Public Suffix List snapshot (MPL-2.0)"]
  end
  subgraph curated["Ellmgate curation (curated/)"]
    TLD["TLD rules"]
    PLAIN["social media and professional networking (plaintext)"]
    HASHED["hashed additions and removals"]
    EXCL["exclusions"]
  end
  NET["safety-net.txt"]
  SW --> BUILD["bun run categories:build"]
  SI --> BUILD
  PSL --> BUILD
  TLD --> BUILD
  PLAIN --> BUILD
  HASHED --> BUILD
  EXCL --> BUILD
  NET --> BUILD
  BUILD --> GATES{"build gates"}
  GATES -->|pass| PACK["pack/categories.pack + pack/manifest.json"]
```

1. Download every pinned list from `raw.githubusercontent.com` at its commit and check its SHA-256 against the lock. Download each repository's licence file at the same commit and check it against the lock and the copy in `licences/`.
2. Parse each list strictly as data: one hostname per line (`domains` format) or `0.0.0.0 host` lines (`hosts` format). Nothing is executed, followed or fetched. Every name goes through IDNA (UTS 46) to ASCII, lower case, no trailing dot, no leading `www.`, and must be a valid hostname. IP addresses, invalid labels, public suffixes and parents of PSL private-section suffixes (shared hosting such as `github.io` or `amazonaws.com`) are rejected and counted.
3. Hosts-format entries keep EXACT semantics (they match only that host); plain lists match the domain and every subdomain.
4. Merge the lists with the curated inputs and TLD rules, apply exclusions, drop anything equal to or under a safety net domain, and remove entries already covered by a whole-domain ancestor with the same categories.
5. Hash each domain (first 8 bytes of SHA-256, big-endian), add the hashed curated entries, apply hashed removals, and write the pack and manifest.

The output is deterministic: the same inputs always produce identical bytes. `createdAt` and `version` come from the lock's snapshot date and revision, not the clock. `bun run categories:build --check` rebuilds in memory and fails if the committed pack differs.

## Categories

| id                        | Label                               | Built from                                                                         |
| ------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------- |
| `adult`                   | Adult content                       | ShadowWhisperer Adult, Sinfonietta pornography, TLD rules, hashed curation         |
| `gambling`                | Gambling                            | ShadowWhisperer Gambling, Sinfonietta gambling, TLD rules, hashed curation         |
| `social-media`            | Social media                        | Plaintext curation seeded from Wikidata and Sinfonietta social                     |
| `professional-networking` | Professional networking             | Plaintext curation                                                                 |
| `malware`                 | Malware and phishing (baseline)     | ShadowWhisperer Malware and Scam                                                   |
| `piracy`                  | Piracy and torrents                 | Hashed curation (limited coverage)                                                 |
| `extremism`               | Extremist and hate sites (limited)  | Hashed curation of sites run by designated hate groups; general platforms excluded |
| `drugs`                   | Illegal drug marketplaces (limited) | Hashed curation of darknet market directories and Tor2web gateways                 |
| `weapons`                 | Firearms retail (limited)           | Hashed curation of firearm and ammunition retailers                                |

Only these ids are accepted; `normaliseCategoryId` ignores case and whitespace and returns `null` for any other name. Current counts are in [`pack/manifest.json`](pack/manifest.json).

TLD rules (`curated/tld-rules.json`) cover top-level domains whose registry restricts or markets them for one purpose: `.xxx`, `.porn`, `.adult` and `.sex` (ICM Registry, now GoDaddy Registry) as adult; `.casino`, `.bet` and `.poker` (Identity Digital) as gambling. Ambiguous TLDs such as `.sexy` or `.bingo` are deliberately left out.

## Sources and licences

Only these sources are allowed: Wikidata (CC0), ShadowWhisperer BlockLists (Unlicense), Sinfonietta hostfiles (MIT), the Public Suffix List (MPL-2.0, build-time only), and Ellmgate curation. No GPL, CC BY-SA, non-commercial or unlicensed data. Licences were verified from the licence file at each pinned commit, and each source's README was checked for claims of copying from other lists. See [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).

The Tranco list is not used: its default list includes Cloudflare Radar data under CC BY-NC 4.0, which rules it out for a commercial build.

## No readable harmful names

Entries in the adult, gambling, malware, piracy, extremism, drugs and weapons categories never appear in plaintext in this repository. Upstream lists are downloaded at build time and only their hashes are committed. Ellmgate's own additions and removals for those categories are stored as 16 character hex hashes in `curated/hashed/`. Social media, professional networking, the safety net and the exclusions are ordinary business domains and are kept in plaintext.

`test/no-plaintext-harmful-names.test.ts` enforces this: it extracts every hostname from every text file in this package, the Rust crate and the governance document, hashes it and its parent domains, and fails if any hash is in a hashed category. When the build cache holds the raw adult list it also checks a sample of it literally. The unmodified Public Suffix List snapshot is exempt because it is upstream data.

## Curating entries

Hashed categories (adult, gambling, malware, piracy, extremism, drugs, weapons):

```bash
bun run categories:add piracy some-domain.example
bun run categories:add adult some-domain.example --exact
bun run categories:remove gambling some-domain.example
bun run categories:build
```

`categories:add` normalises the name, refuses public suffixes, PSL private-section parents and anything equal to or under a safety net domain, hashes it locally and writes only the hash to `curated/hashed/<category>.add.txt`. `--exact` limits the entry to that host. `categories:remove` deletes a curated addition, or records the hash in `curated/hashed/<category>.remove.txt` so the category is dropped from an upstream entry. The plaintext name never leaves your machine. Do not paste names into commit messages or pull requests.

Social media and professional networking use the same commands but write plaintext to `curated/social-media.txt` and `curated/professional-networking.txt`. Keep messaging apps, mail portals and LinkedIn out of social media, and never add the parent of a shared hosting platform (add `tumblr.com exact` rather than `tumblr.com`).

False positives from upstream lists go in `curated/exclusions.txt` (plaintext, because they are benign): `domain` removes the domain and everything under it; `domain exact` removes only that entry and keeps listed subdomains, which suits portals whose adult content sits on specific hosts.

Curated files hold data only, with no comments, because the curation commands rewrite them sorted.

## Safety net

`safety-net.txt` lists business-critical registrable domains: identity providers, Microsoft, Google, Apple, Atlassian, GitHub, GitLab, package registries, cloud consoles, AI providers, collaboration tools, security references and the parents of shared hosting platforms. The build drops any entry equal to or under one of them, and readers ignore category and threat feed matches for hosts under them (`categoriseHost` in TypeScript, `SafetyNet::covers` and `decide` in Rust). An administrator's own blocked domains still apply, and allowlist mode still applies.

## Build gates

The build fails, and writes nothing, when:

- a downloaded list or licence file does not match its pinned SHA-256, or a committed licence copy, the PSL snapshot or the Wikidata seed was edited;
- any entry is equal to or under a safety net domain (for hashed entries: equal to one);
- any entry is a PSL private-section parent or a public suffix other than a TLD rule;
- any category, or the total, changes by more than 15% against the committed manifest (pass `--allow-churn` after reviewing, and for the very first build);
- any category is empty;
- a curated file holds an invalid, unnormalised or duplicate entry.

## Refresh

An internal refresh workflow (not part of the Community repository) runs on the 3rd of every month and on demand. It bumps every pinned commit to the latest upstream commit (`bun run categories:refresh`), stops if an upstream licence file changed, rebuilds with the gates, runs this package's tests, and opens a pull request against `develop` whose description is the manifest diff: counts per category and source, and churn. A run dispatched with `allow_churn` accepts a change above 15%. Pull requests opened with the workflow token do not start other workflows; close and reopen the pull request to run CI.

## Reading packs

The package has two entry points. `@ellmgate-ai/web-categories` is browser safe: category ids, labels and help (`CATEGORIES`), the Zod inputs, host normalisation, domain pattern matching, the safety net type and parser, and `decide`, `decideUrl` and `explainHost`, the TypeScript mirror of the Rust crate's decision order. `platform-core`, the desktop app and the admin console's Svelte pages import only this entry. `@ellmgate-ai/web-categories/node` adds everything that needs Node or Bun: hashing, the pack reader and writer, the manifest parser and the bundled pack loaders. `src/browser-safe.test.ts` fails if the main entry ever reaches a module that imports `node:` or the hashing code.

```ts
import { categoriseHost, loadBundledPack, loadBundledSafetyNet } from "@ellmgate-ai/web-categories/node"

const { pack, manifest } = await loadBundledPack()
const safetyNet = await loadBundledSafetyNet()
categoriseHost(pack, "www.example.com", safetyNet)
```

`decodePack(bytes)` validates the header, category table, entry table length, ordering and flags. `pack.lookup(host)` returns category ids; `pack.lookupMask(host)` returns the bitmask. `buildThreatFeedPack(domains, safetyNet)` builds an Enterprise threat feed pack with the single category `threat-feed`, dropping an entry that equals a safety net domain (entries under one are kept). `mergeThreatFeedPacks(packs)` merges several feed packs by hash.

## Pack format v1

Little-endian. `EGCP` magic, `u16` version (1), `u16` reserved (0), `u16` category count, then each category id as a `u8` length and UTF-8 bytes (index = order, at most 32), a `u32` entry count, then 13 byte entries sorted by hash with no duplicates: `u64` hash (first 8 bytes of SHA-256 of the normalised domain read big-endian), `u32` category bitmask, `u8` flags (bit 0 EXACT). A lookup normalises the host, strips one leading `www.`, hashes each suffix from the full host down to the TLD, and ORs in the categories of each match, skipping EXACT entries unless the suffix is the full host.

## Tests

```bash
bun test
bun run typecheck
bun run categories:fixtures
```

`categories:fixtures` regenerates the cross-language fixtures in `packages/web-category-pack/tests/fixtures/` from `test/fixture-spec.ts`; a TypeScript test fails if they are stale and the Rust tests assert the same lookups.
