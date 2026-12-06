# Third-party data in the web category pack

The category pack (`pack/categories.pack`) is built from the sources below and from Ellmgate's own curation. Each upstream source is pinned to a git commit in `sources.lock.json`; its licence was read from the licence file at that commit, and a byte-for-byte copy of that file is kept in `licences/`. The build refuses to run if an upstream licence file changes.

Domain names in the pack are stored only as truncated SHA-256 hashes.

## Sinfonietta hostfiles (MIT)

- Repository: https://github.com/Sinfonietta/hostfiles
- Lists used: `pornography-hosts` (adult), `gambling-hosts` (gambling)
- Also used as a curation seed for the plaintext social media list (`curated/social-media.txt`)
- Licence copy: [`licences/Sinfonietta-hostfiles-MIT.txt`](licences/Sinfonietta-hostfiles-MIT.txt)

```text
The MIT License (MIT)

Copyright (c) 2016 Sinfonietta

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## ShadowWhisperer BlockLists (Unlicense)

- Repository: https://github.com/ShadowWhisperer/BlockLists
- Lists used: `RAW/Adult` (adult), `RAW/Gambling` (gambling), `RAW/Malware` and `RAW/Scam` (malware)
- Licence copy: [`licences/ShadowWhisperer-BlockLists-UNLICENSE.txt`](licences/ShadowWhisperer-BlockLists-UNLICENSE.txt)

These lists are released into the public domain under the Unlicense. No attribution is required; Ellmgate acknowledges the maintainer's work here.

## Public Suffix List (MPL-2.0)

- Repository: https://github.com/publicsuffix/list
- File: `data/public_suffix_list.dat`, an unmodified snapshot used only at build time to reject public suffixes and parents of shared hosting domains
- Licence copy: [`licences/publicsuffix-list-MPL-2.0.txt`](licences/publicsuffix-list-MPL-2.0.txt)

The snapshot is distributed unmodified under the Mozilla Public License 2.0, with its original licence header intact. MPL-2.0 applies file by file: the snapshot remains under the MPL, its source form is the file itself, and bundling it alongside differently licensed code (a "Larger Work" under section 3.3) is permitted. Nothing derived from it is shipped in the pack. The current version of the list is available at https://publicsuffix.org/list/public_suffix_list.dat.

## Wikidata (CC0 1.0)

- Endpoint: https://query.wikidata.org/sparql (query recorded in `sources.lock.json`)
- File: `curated/wikidata-social-seed.tsv`, rows from a snapshot of social networking services (Q3220391) and their official websites, kept after curation

Wikidata's structured data is dedicated to the public domain under CC0 1.0 Universal. No attribution is required; Ellmgate credits Wikidata as a courtesy.

## Ellmgate curation

TLD rules (`curated/tld-rules.json`), the social media and professional networking lists, the hashed curated entries, the exclusions and the safety net are Ellmgate's own work and are covered by the repository licence.
