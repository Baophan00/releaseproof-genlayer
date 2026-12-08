# ReleaseProof

**Release claims, checked at the source.**

ReleaseProof is a public ledger for software releases. A maintainer registers a GitHub repository and a tag; anyone can then ask the contract to verify that claim. In one consensus round, every GenLayer validator fetches the public GitHub release API itself, parses the JSON, requires the returned tag to equal the claimed tag, and must agree on the release facts before anything is marked verified. There is no model call and no submitter-issued badge.

- **Live app:** https://releaseproof-genlayer.surge.sh
- **Contract (GenLayer Studio):** [`0xd4E07c0bE575Bd1127dDE9E11c6a39f30a739dfc`](https://explorer-studio.genlayer.com/address/0xd4E07c0bE575Bd1127dDE9E11c6a39f30a739dfc)
- **Deploy transaction:** [`0x8e1ba08db8cc624952fbac4eb4f22de5244c5db450bd6d53835daadf85123757`](https://explorer-studio.genlayer.com/tx/0x8e1ba08db8cc624952fbac4eb4f22de5244c5db450bd6d53835daadf85123757)
- **Repository:** https://github.com/Baophan00/releaseproof-genlayer

## What is actually checked

The contract builds this URL from the registered claim:

```
https://api.github.com/repos/{owner}/{name}/releases/tags/{tag}
```

Every validator calls `gl.nondet.web.render(url, mode="text")` inside the nondeterministic block and checks the returned JSON. The tag must match exactly. Draft releases are refused. The release URL must be `https`. These fields form one canonical string:

```
tag_name, name, published_at, html_url, target_commitish,
asset count, first five asset names
```

`gl.eq_principle.strict_eq` compares that string exactly across validators. Only when the round agrees does the contract store:

| Field | Source |
| --- | --- |
| `title` | GitHub `name` (falls back to `tag_name`) |
| `published_at` | GitHub `published_at` |
| `assets_count` | length of GitHub `assets` |
| `release_url` | GitHub `html_url`, required to be https |
| `target_commitish` | GitHub `target_commitish` |
| `verified_at` | block execution time |
| `status` | `verified` |

A non-JSON answer, a 404, an unreachable API, a missing field, an insecure URL, a draft or a different tag raises a `UserError` and writes **nothing**. A failed check cannot become a verified record.

For an already-verified record a failed re-check likewise writes nothing: the stored facts, `status` and `verified_at` are preserved exactly as they were. That preserved record is a historical attestation of the last successful check; it does **not** establish that the release still exists on GitHub today. Only a successful re-check refreshes the stored facts and `verified_at`.

## Contract API

| Method | Kind | Result |
| --- | --- | --- |
| `register(repo, tag)` | write | Creates a pending claim. `repo` must be exactly `owner/name`; `tag` is 1–100 safe characters. The duplicate key lowercases the repository (GitHub repository names are case-insensitive) but keeps the tag's exact case (Git tags are case-sensitive), so a wrong-case tag cannot block the correct tag and case-distinct tags can coexist as separate claims. Repository and tag keep the submitter's case in the record. |
| `verify(release_id)` | write | Anyone may call it. Fetches GitHub, requires consensus on the canonical string, then stores the verified facts. Re-verifying refreshes the record and `verified_at`. A failed re-check writes nothing and preserves the previous attestation unchanged; it does not establish current existence on GitHub. |
| `get_release(release_id)` | view | One record. |
| `list_releases(offset, limit)` | view | Newest-first ledger, max 100 per page. |
| `releases_of(owner)` | view | Newest-first records for one repository owner, case-insensitive. |
| `stats()` | view | `{releases, pending, verified, repositories}`. |
| `is_verified(release_id)` | view | Boolean view over the stored status. |

Storage: `releases: TreeMap[str, Release]`, `release_ids: DynArray[str]`, `keys: TreeMap[str, str]` (lowercased `repo` + `@` + exact-case `tag` → id), `next_id: u256`. The `Release` dataclass stores `id` and `assets_count` as `u256`.

There is deliberately no method that accepts a status. `register` takes only `repo` and `tag`; `verify` takes only `release_id`.

## Live records

Two real releases were registered and verified against the live GitHub API on Studio:

| # | Repository | Tag | Title | Published | Assets | Target | Verified at (UTC) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `genlayerlabs/genlayer-js` | `v2.2.0` | `v2.2.0` | 2026-11-26T13:38:29Z | 0 | `main` | 2026-12-08T03:26:11Z | verified |
| 2 | `genlayerlabs/genlayer-js` | `v2.1.0` | `v2.1.0` | 2026-11-25T11:43:56Z | 0 | `main` | 2026-12-08T03:26:50Z | verified |

`stats()` at the time of writing: `{"releases": 2, "pending": 0, "verified": 2, "repositories": 1}`.

Seed transactions:

- register v2.2.0: `0x668aef2d119fa87bf742d8b8c8db342abb74616d7b1cb54d991b160e2be9c4e8`
- register v2.1.0: `0xf1f20a76a02f9ee47e6f5035186444cbcaf96628e551e25aa0fb3469bf1d60a7`
- verify v2.2.0: `0x51794d1f4896148136ff2d9829a0dcacd73a190136fb30396e88a82b2108cc63`
- verify v2.1.0: `0x3b95840b5988aa758f1441d514b437dc58c7d9fe67c2bf5f480d03c163a80836`

## App

The console is framework-free HTML/CSS/JS with a locally bundled `genlayer-js` 2.2.0 (`esbuild`, no CDN import). It includes:

- a landing hero and ledger table with search and status filters;
- a register form with a live GitHub API preview;
- a release detail page with verified fields, the source URL, the exact endpoint that was read, and a re-check action;
- an **Acting as** selector with three fixed demo keys, clearly marked *demo keys · no funds*;
- a fee estimate before every write (`leaderTimeunitsAllocation: 600`, `validatorTimeunitsAllocation: 600`, `executionBudgetPerRound: 20000000000000000`, `totalMessageFees: 0`, `appealRounds: 0`, `rotations: [0n]`), `FINALIZED` receipt waits, and transport retries;
- skeleton loading, a manual **Refresh** button, and a localStorage last-good read that is only shown when a live read fails. There is no auto-refresh.

Untrusted values from GitHub and from the contract are rendered with `textContent` only; the app never uses `innerHTML`.

### Screens

| Public ledger | Verified release |
| --- | --- |
| ![Public ledger](docs/ledger-desktop.png) | ![Verified release detail](docs/detail-verified.png) |

| Pending claim | Mobile ledger |
| --- | --- |
| ![Pending release detail](docs/detail-pending.png) | ![Mobile ledger](docs/mobile-ledger.png) |

## Tests

```bash
/Users/baophan/agent-escrow-genlayer/.venv/bin/python -m pytest tests/direct -q
```

**36 passed.** The suite covers registration validation, duplicate refusal for the same repository and exact tag regardless of repository case, a wrong-case tag not blocking the correct tag while case-distinct tags coexist and only the correct-case claim verifies, preserved case, exact field storage, tag mismatch, draft, 404, non-JSON, unreachable, missing fields, insecure URLs, asset counts, oversized bodies, views, pagination, owner filtering, stats, re-verification timestamps, a successful verification followed by a failed re-check preserving the historical attestation exactly, and a regression that a submitter cannot flag a record verified without an API match.

`tests/direct/test_method_signature.py` adds AST checks: the exact `Depends` header, every method self-first with a return annotation, no static methods, the exact storage types, and no status parameter on the write surface.

## Run locally

```bash
npm install
npm run build:app
python3 -m http.server 4173 --directory app
# open http://127.0.0.1:4173
```

Deploy the contract and seed the two releases:

```bash
node scripts/deploy_studionet.js
node scripts/seed_studionet.js <contract address>
```

The deploy script creates `scripts/.releaseproof-keys.json` with mode `600` on first run. The file is gitignored and contains the deployer and submitter keys.

Deploy the static app:

```bash
surge app releaseproof-genlayer.surge.sh
```

## Evidence

| Check | Result |
| --- | --- |
| Direct test suite | 36 passed (genlayer-test direct mode) |
| Contract deploy | `0x8e1b…3757`, leader `execution_result = SUCCESS` |
| `stats()` after deploy | `{"releases":0,"pending":0,"verified":0,"repositories":0}` |
| Seed round | 2/2 releases verified, leader `SUCCESS` on all four writes |
| Source parity | Deploy transaction `contract_code` (base64-decoded) is byte-identical to `contracts/release_proof.py`; SHA-256 `a234a3e8480e0b1feb37fe3a65a75f730ef1d066685e7edfe02ff02db6b02cc1` |
| Explorer | address and deploy tx both HTTP 200 |
| Live app | HTTP 200 at https://releaseproof-genlayer.surge.sh; desktop and 390 px mobile checked |

## Limitations

- GitHub's unauthenticated API is rate-limited per validator IP; a rate-limited read is refused, not turned into a verification.
- Tags are restricted to safe single-segment characters (`A-Z a-z 0-9 . _ -`) so the API URL cannot be steered.
- Only the release's JSON facts are stored. The release body is not stored or trusted.
- The GitHub API is the source. A failed re-check (404, draft, tag mismatch, unreachable API, malformed response, missing field, insecure URL) writes nothing: a pending claim stays pending, and an already-verified record keeps its last successful attestation unchanged. That preserved attestation is historical evidence of the last successful check only; it does not establish that the release still exists on GitHub today, and it is not removed by a failed check. Only a successful re-check updates the stored facts and `verified_at`.

## License

MIT
