# ReleaseProof

**Release claims, checked at the source.**

ReleaseProof is a public ledger for software releases. A maintainer registers a GitHub repository and a tag; anyone can then ask the contract to verify that claim. In one consensus round, every GenLayer validator fetches the public GitHub release API itself, parses the JSON, requires the returned tag to equal the claimed tag, and must agree on the release facts before anything is marked verified. There is no model call and no submitter-issued badge.

- **Live app:** https://releaseproof-genlayer.surge.sh
- **Contract (GenLayer Studio):** [`0xcee39fdE5c5CA4fcB71C2EDE1E9E2876778679D2`](https://explorer-studio.genlayer.com/address/0xcee39fdE5c5CA4fcB71C2EDE1E9E2876778679D2)
- **Deploy transaction:** [`0x8c582a69c5abd5a15ca595d947a92eeeb8cd21cce4ae999d51d7836b394a321f`](https://explorer-studio.genlayer.com/tx/0x8c582a69c5abd5a15ca595d947a92eeeb8cd21cce4ae999d51d7836b394a321f)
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

## Contract API

| Method | Kind | Result |
| --- | --- | --- |
| `register(repo, tag)` | write | Creates a pending claim. `repo` must be exactly `owner/name`; `tag` is 1–100 safe characters. Duplicate `repo@tag` keys are refused case-insensitively. Repository and tag keep the submitter's case in the record. |
| `verify(release_id)` | write | Anyone may call it. Fetches GitHub, requires consensus on the canonical string, then stores the verified facts. Re-verifying refreshes the record and `verified_at`. |
| `get_release(release_id)` | view | One record. |
| `list_releases(offset, limit)` | view | Newest-first ledger, max 100 per page. |
| `releases_of(owner)` | view | Newest-first records for one repository owner, case-insensitive. |
| `stats()` | view | `{releases, pending, verified, repositories}`. |
| `is_verified(release_id)` | view | Boolean view over the stored status. |

Storage: `releases: TreeMap[str, Release]`, `release_ids: DynArray[str]`, `keys: TreeMap[str, str]` (`repo@tag` lowercase → id), `next_id: u256`. The `Release` dataclass stores `id` and `assets_count` as `u256`.

There is deliberately no method that accepts a status. `register` takes only `repo` and `tag`; `verify` takes only `release_id`.

## Live records

Two real releases were registered and verified against the live GitHub API on Studio:

| # | Repository | Tag | Title | Published | Assets | Target | Verified at (UTC) | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `genlayerlabs/genlayer-js` | `v2.2.0` | `v2.2.0` | 2026-11-26T13:38:29Z | 0 | `main` | 2026-12-04T09:59:22Z | verified |
| 2 | `genlayerlabs/genlayer-js` | `v2.1.0` | `v2.1.0` | 2026-11-25T11:43:56Z | 0 | `main` | 2026-12-04T09:55:21Z | verified |
| 3 | `genlayerlabs/genlayer-js` | `v2.0.0` | — | — | — | — | — | pending |

Record 3 was registered through the app form and intentionally left pending, so the live ledger demonstrates the separation between a claim and a checked release. Pressing **Check against GitHub** on that record runs the same real verification round.

`stats()` at the time of writing: `{"releases": 3, "pending": 1, "verified": 2, "repositories": 1}`.

Seed transactions:

- register v2.2.0: `0x95008ba020402000ec48b7d481cdc3aad910f4bcffb552cfcaa53870bee1e91f`
- register v2.1.0: `0x15657960ca46e876d60026cc8cc7061a542356a6d8c0dd22441c803da4d7ba37`
- verify v2.2.0: `0xca0297db91f3c2391763959a1eeb791c3f02cbf46c537ee85a47f6fcc95babdf`
- verify v2.1.0: `0xf99e65ba62dd7ae2232a849704125be1d49ee6c5c7be0dd8518589cbadacc4ab`
- pending claim v2.0.0: registered through the live register form; record id 3.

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

**33 passed.** The suite covers registration validation, case-insensitive duplicate refusal, preserved case, exact field storage, tag mismatch, draft, 404, non-JSON, unreachable, missing fields, insecure URLs, asset counts, oversized bodies, views, pagination, owner filtering, stats, re-verification timestamps, and a regression that a submitter cannot flag a record verified without an API match.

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
| Direct test suite | 33 passed in 1.86 s (Python 3.13.7, genlayer-test 0.29.2) |
| Contract deploy | `0x8c58…321f`, leader `execution_result = SUCCESS` |
| `stats()` after deploy | `{"releases":0,"pending":0,"verified":0,"repositories":0}` |
| Seed round | 2/2 releases verified, leader `SUCCESS` on all four writes |
| Source parity | `genlayer code` output after stripping the `Result:` wrapper is byte-identical to `contracts/release_proof.py`; SHA-256 `903cddbf46a9e4e85521286dd43f25f9260b553172fc8b3235f677edc542c307` |
| Explorer | address and deploy tx both HTTP 200 |
| Live app | HTTP 200 at https://releaseproof-genlayer.surge.sh; desktop and 390 px mobile checked |

## Limitations

- GitHub's unauthenticated API is rate-limited per validator IP; a rate-limited read is refused, not turned into a verification.
- Tags are restricted to safe single-segment characters (`A-Z a-z 0-9 . _ -`) so the API URL cannot be steered.
- Only the release's JSON facts are stored. The release body is not stored or trusted.
- The GitHub API is the source. If GitHub changes or removes a release, a re-check will change the record accordingly.

## License

MIT
