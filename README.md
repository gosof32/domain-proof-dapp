# Domain Proof dApp

**Prove a wallet owns a domain.** A web app for the GenLayer Domain Proof
Intelligent Contract: you claim a domain, publish a proof file at
`/.well-known/genlayer-proof.txt` (or a DNS TXT record), and anyone calls
`verify` — GenLayer validators fetch the file themselves and must agree, byte
for byte, on status, method, address, nonce and body hash before the binding
is stored. No LLM, no oracle operator, no API key, no admin, no money moves.

- Contract on GenLayer Studionet (chain 61999):
  [`0xB086aa47e3c370C595E72474b001f7b5a4e4F71b`](https://explorer-studio.genlayer.com/address/0xB086aa47e3c370C595E72474b001f7b5a4e4F71b)
- Contract source: [`contracts/domain_proof.py`](contracts/domain_proof.py) (884 lines, the exact deployed code; canonical repo with tests and the full deployment record: [gosof32/genlayer-domain-proof](https://github.com/gosof32/genlayer-domain-proof))
- **Live demo:** not deployed yet — the user deploys this repo to Vercel himself (see below).

## What it is

| Who | Does what |
|---|---|
| **Claimant** | `claim(domain)`: opens a claim and gets a nonce plus the exact proof text to publish — `address=<your address>`, `nonce=<nonce>`, `chain=61999`, `domain=<domain>` at `https://<domain>/.well-known/genlayer-proof.txt`, or `genlayer-proof address=… nonce=…` as a TXT record on `_genlayer.<domain>`. Can `release` a claim at any time. |
| **Anyone** | `verify(claim_id)`: triggers the consensus check. The leader fetches the proof file; validators re-fetch and vote yes only if the canonical tuple (status, method, address, nonce, body hash) is strictly equal to theirs. A VERIFIED claim is refreshed or revoked on re-verify; `recheck` is the explicit "is this still true?" for VERIFIED claims. At most one check per 5 minutes per claim. |
| **Consumer** | `is_verified(domain, address, max_age_hours)`: the one-line check other contracts and apps build on — true only if the address is the domain's active owner and was verified within the given hours (0 = the contract TTL, 720h). `owner_of(domain)`, `domains_of(address)`, `claims_of(address)` answer the rest. |

Claim states: `PENDING` → `VERIFIED` → (`REVOKED` | `SUPERSEDED` | `RELEASED`). A check's
status tells the story: `VERIFIED` (the proof names this claim's address and nonce),
`MISMATCH` (a well-formed proof for someone/something else — revokes a VERIFIED claim),
`NOT_FOUND` (no proof file, or no DNS record — revokes a VERIFIED claim), or `UNREADABLE`
(the proof could not be read — recorded only, never revokes).

## Features

- **Registry stats** from `get_stats` (claims, checks by status, owned domains, transfers, revocations, releases) and the deployment config from `get_config`.
- **Claim a domain** with the contract's own domain validation — the form dry-runs `check_domain_name` first, so a URL, an IP, `localhost`, or a special-use name fails fast with the contract's own message, before any wallet prompt. On success it shows the claim ID, nonce, proof URL, the exact proof text (copyable), and the DNS TXT alternative.
- **Verify / recheck / release** a claim by ID, with the 5-minute per-claim limit enforced in the UI (next allowed time shown); the on-chain `[TOO_SOON]` error is surfaced if the limit is hit anyway.
- **Look up**: `is_verified`, `owner_of`, `domains_of`, `claims_of`, `get_claim`, `get_domain`, `get_claim_history`, plus a recent-claims list (`list_claims`).
- **Wallet**: injected MetaMask / any EIP-1193 wallet, adds and switches to GenLayer Studionet (chain 61999). The app never holds a key; every write is signed by the user's wallet. Reads need no wallet.
- **Transaction log**: every write tracked submitted → pending consensus → finalized (or error), with hash, status, consensus and execution result. A transaction only counts once FINALIZED with validator agreement and a successful execution.

## Live contract and transaction evidence

The reference deployment ran on Studionet on 2026-11-30: contract deployed, then the
no-domain test from the contract repo's README — `claim("github.com")` and `verify(1)` —
both FINALIZED. Validators really fetched `https://github.com/.well-known/genlayer-proof.txt`
and got a 404, so the claim stays `PENDING` exactly as designed (`npm run smoke:studionet`
checks all of this read-only):

| Step | Result |
|---|---|
| Deploy, 2026-11-30 21:03:01 WIB | contract `0xB086aa47e3c370C595E72474b001f7b5a4e4F71b`, constructor chain 61999 / proof TTL 720h / claim TTL 72h / DNS fallback on (verified live via `get_config`) |
| `check_domain_name("github.com")` | `ok: true` |
| `check_domain_name("https://localhost:8080/x")` | `ok: false` — "give a bare domain, not a URL (no scheme)" |
| `claim("github.com")`, 2026-11-30 14:06:35 UTC | claim #1, nonce `ad8af3d3d52d59abc3676a5608ad0907`, expires 2026-12-03T14:06:35Z |
| `verify(1)`, 2026-11-30 14:08:26 UTC | `NOT_FOUND` / `http_404`, `PENDING` → `PENDING` |
| `get_stats()` after | claims 1, checks 1, checks_not_found 1, owned_domains 0 |

Key transactions (explorer: `https://explorer-studio.genlayer.com/tx/<hash>`):

- deploy
  `0x1c804359a69b1c5ce78288c65b31aea5c4fb06dca84dd05f950d0ec718faa180`
- claim #1
  `0xa0144cf659777b3f01fb8495157ec6b5fb3c9a52d4d6c3650776a75f323c53ba`
- verify #1
  `0xa46171a62c1a926ba6f75c55fc65e18a880e84ab78a623552cb1a3ade4aa04ab`

Note: in both the claim and verify dialogs, 3 of 5 validators voted Agree/SUCCESS and 2
showed ERROR / Idle ("Validator execution cancelled after quorum"); consensus still
reached and both transactions finalized.

**A full `VERIFIED` demo still needs a domain the user controls** — publish the proof
file from a claim, then `verify` and watch the claim go `VERIFIED` with `owner_of`
returning the claimant address.

## Run locally

```bash
npm install
npm run dev              # http://localhost:5173
npm test                 # vitest tests (Testing Library, all chain calls mocked)
npm run build            # production build into dist/
npm run smoke:studionet  # read-only check of the live contract (no wallet, no writes)
```

Point the app at your own deployment with `VITE_CONTRACT_ADDRESS` (see `.env.example`). Without it the app uses the reference contract above.

Reads work with no wallet. Writes need MetaMask (or any EIP-1193 wallet)
connected to Studionet with test GEN. The dApp asks MetaMask to switch to
Studionet (adding the network if it is missing) before any write.

## Deploy to Vercel

1. In Vercel, **Add New → Project** and import `gosof32/domain-proof-dapp`.
2. Framework preset: **Vite** (build `npm run build`, output `dist`, both detected automatically).
3. No environment variables are needed. Optionally set `VITE_CONTRACT_ADDRESS` to use another deployment.
4. Deploy. No server, rewrites or secrets: the app reads Studionet's public RPC from the browser and the user's wallet signs.

`base: "./"` makes `dist/` work on GitHub Pages or any static host too.

## Architecture

```
src/lib/proof.js         reads, formatting, claim rules mirrored from the contract,
                         check timing, domain/address validation (pure, unit-tested)
src/lib/wallet.js        injected-wallet connect, Studionet add/switch, write → PENDING → FINALIZED
src/lib/tx.js            receipt interpretation (status, consensus, execution, revert reason)
src/components/          StatsPanel, ClaimPanel, VerifyPanel, LookupPanel, TxLog, CopyButton, Icons
src/config.js            contract address (VITE_CONTRACT_ADDRESS override), Studionet, RPC, explorer
scripts/smoke-read.mjs   read-only smoke test against the live contract
tests/frontend/          vitest: formatting, validation, claim rules, wallet, receipts, App flows
```

Contract API (from `contracts/domain_proof.py` in the contract repo):

| Call | Kind | Args |
|---|---|---|
| `get_stats()`, `get_config()` | view | → registry stats / deployment config |
| `get_claim(id)`, `get_claim_history(id)`, `list_claims(offset, limit)` | view | → one claim / its checks (newest first) / paged claims |
| `get_domain(domain)` | view | → owner, owner claim, open claims, domain events |
| `owner_of(domain)`, `is_verified(domain, address, max_age_hours)` | view | → current fresh owner / the one-line verified check |
| `domains_of(address)`, `claims_of(address)` | view | → domains / open claims of an address |
| `check_domain_name(domain)` | view | → `{domain, ok, error}` dry-run of the name rules |
| `claim(domain)` | write | anyone, returns claim_id + nonce + file_body + dns_txt |
| `verify(claim_id)` | write | anyone, ≤ once per 5 min per claim |
| `recheck(claim_id)` | write | anyone, VERIFIED claims only |
| `release(claim_id)` | write | claimant only |

The UI's button rules mirror the contract's guards (`checkAllowed`,
`isClaimant`, `validateDomain` in `src/lib/proof.js`); the contract still enforces every rule.

## Limits

- **Ownership = serving control.** A compromised web host or DNS can prove the domain, exactly like ACME HTTP-01. Use a short `max_age_hours` for high-value decisions.
- **Exact host only.** `example.org` and `www.example.org` are different domains; a proof on one says nothing about the other or about subdomains. No wildcards.
- **Revocation is pull-based.** Nothing watches the file. Someone has to call `recheck`, or consumers rely on `max_age_hours`/the TTL.
- **Live web, live consensus.** A site that serves different content to different validators (geo, A/B, bot filters, rate limits) won't reach consensus until it serves the same file to all; the transaction is retried and no state changes.
- **DNS fallback depends on dns.google.** It's off by constructor flag if you'd rather not trust one resolver; DNSSEC is not checked.
- **One address per domain.** A domain has one active owner at a time.
- Studionet test GEN has no value. Get some from the Studionet faucet/tooling before claiming or verifying; this app does not fund accounts.
- The Studionet RPC is a testnet endpoint and can be intermittently slow or unavailable; reads retry on the next load.

## Verification done

- `node --check` on `src/lib/*.js`, `src/config.js` and
  `scripts/smoke-read.mjs`: syntax OK. (JSX files cannot be `node --check`ed;
  they are verified by `npm test` / `npm run build`.)
- Every contract method name and argument order was checked against
  `contracts/domain_proof.py` (884 lines, sdk v0.2.16) — all 4 writes and all
  11 views used by the app, including the exact return-dict keys the panels
  render (`claim_id`, `nonce`, `file_body`, `dns_name`, `dns_txt`;
  `status`, `reason`, `method`, `http_status`, `state_before`, `state_after`,
  `fresh_until`; `get_stats` / `get_config` keys).
- The domain validation in `src/lib/proof.js` mirrors `_domain_error` in
  `domain_proof.py` message-for-message (same order, same strings), and is
  covered by tests including the README's negative example
  (`https://localhost:8080/x` → "give a bare domain, not a URL (no scheme)").
- `contracts/domain_proof.py` in this repo is byte-identical to the deployed
  contract source (sha256 `7b8338b535c61347a2de0fee4d98bb21e0e4ec6dab49bd99ba79ab474647801e`).
- The live test evidence above (claim #1, verify #1, stats) was verified
  against the Studio explorer and the contract's own reads on 2026-11-30.
- No secrets, keys or passwords anywhere in these files. No invented URLs,
  addresses or SDK methods.

## Not verified (honest limits)

- **No live browser end-to-end run of this Vite build was performed here.**
  `npm install` / `npm run build` / `npm test` could not run in the build
  environment (npm registry fetch blocked), so the test suite and the
  production bundle are unverified until first run (locally or on Vercel).
  `package-lock.json` is likewise not present — it is generated on first
  `npm install` (locally or by Vercel).
- **The MetaMask write flow has not been tested live from this frontend.**
  Reads are verified live (see above, via the Studio session); claim/verify/
  recheck/release are verified at the SDK + contract level and through the
  Studio deployment session, but no write has been sent from this frontend yet.
- **The fee fallback is untested live.** Writes first try without fees; if
  the SDK rejects the call for missing fees, the app calls
  `estimateTransactionFeesForWrite` and retries once with the estimated
  preset. That retry path is documented SDK behaviour, not tested live here.
- **Transaction-hash explorer links are not included.** Only the contract
  address explorer link is used, because that URL pattern was verified;
  the explorer's per-transaction URL pattern was not. Hashes are shown as
  text with a copy button.
- **Verify/recheck consensus timing** (~1–2 min) is from observation of the
  deployment session, not a guarantee.

## License

MIT
