// Read-only smoke test against the live Domain Proof contract on GenLayer Studionet.
// Uses the same read helpers and expectation data as the app. No wallet, no key, no writes.
//   npm run smoke:studionet            (or: node scripts/smoke-read.mjs [contractAddress])
import { createClient } from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { EXPECTED_CONFIG, EXPECTED_MIN_STATS, readClaim, readConfig, readStats } from "../src/lib/proof.js";

const address = process.argv[2] || process.env.CONTRACT_ADDRESS || "0xB086aa47e3c370C595E72474b001f7b5a4e4F71b";
const client = createClient({ chain: studionet });

let ok = true;
const fail = (msg) => {
  ok = false;
  console.log(`✗ ${msg}`);
};

const config = await readConfig(client, address);
console.log(`config: chain ${config.chain_id} · proof TTL ${config.proof_ttl_hours}h · claim TTL ${config.claim_ttl_hours}h · DNS fallback ${config.dns_fallback}`);
for (const [k, v] of Object.entries(EXPECTED_CONFIG)) {
  if (String(config[k]) !== String(v)) fail(`config ${k} = ${config[k]} (expected ${v})`);
}

const stats = await readStats(client, address);
console.log(`stats: ${stats.claims} claims, ${stats.checks} checks (${stats.checks_verified} verified, ${stats.checks_mismatch} mismatch, ${stats.checks_not_found} not found, ${stats.checks_unreadable} unreadable), ${stats.owned_domains} owned domains, ${stats.transfers} transfers, ${stats.revocations} revocations, ${stats.releases} releases`);
for (const [k, v] of Object.entries(EXPECTED_MIN_STATS)) {
  if (Number(stats[k]) < v) fail(`stats ${k} = ${stats[k]} (expected at least ${v})`);
}

// Claim #1 is the live no-domain test of 2026-11-30: github.com, still PENDING.
const claim = await readClaim(client, address, 1);
console.log(`claim #1: ${claim.domain} · state ${claim.state} · claimant ${claim.claimant} · checks ${claim.check_count} · last ${claim.last_status}/${claim.last_reason}`);
if (claim.domain !== "github.com") fail(`claim #1 domain = ${claim.domain} (expected github.com)`);
if (claim.state !== "PENDING") fail(`claim #1 state = ${claim.state} (expected PENDING)`);
if (claim.nonce !== "ad8af3d3d52d59abc3676a5608ad0907") fail(`claim #1 nonce = ${claim.nonce} (expected ad8af3d3d52d59abc3676a5608ad0907)`);
if (claim.last_status !== "NOT_FOUND" || claim.last_reason !== "http_404") {
  fail(`claim #1 last check = ${claim.last_status}/${claim.last_reason} (expected NOT_FOUND/http_404)`);
}

console.log(ok ? "SMOKE OK" : "SMOKE MISMATCH");
process.exit(ok ? 0 : 1);
