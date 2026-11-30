// Claims, checks and stats shaped exactly like the contract returns them
// (see the live Studionet run, 2026-11-30: claim #1 github.com).
export const OWNER = "0x23b978d74e73f77988e61558b4a543a19e957e";
export const OUTSIDER = "0x3D0c0A2a8BC8E98B78cB6ced2d11397Be229b57e";
export const H = 3_600_000;

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");

export function rawClaim(over = {}, now = Date.now()) {
  return {
    id: 1,
    domain: "github.com",
    claimant: OWNER,
    nonce: "ad8af3d3d52d59abc3676a5608ad0907",
    state: "PENDING",
    created_at: iso(now - 2 * H),
    nonce_expires_at: iso(now + 70 * H),
    nonce_expired: false,
    check_count: 1,
    last_checked_at: iso(now - 2 * H),
    last_status: "NOT_FOUND",
    last_reason: "http_404",
    last_method: "",
    last_body_sha256: "",
    first_verified_at: "",
    last_verified_at: "",
    fresh_until: "",
    fresh: false,
    is_owner: false,
    ended_at: "",
    ended_reason: "",
    file_url: "https://github.com/.well-known/genlayer-proof.txt",
    file_body: `address=${OWNER.toLowerCase()}\nnonce=ad8af3d3d52d59abc3676a5608ad0907\nchain=61999\ndomain=github.com\n`,
    dns_name: "_genlayer.github.com",
    dns_txt: `genlayer-proof address=${OWNER.toLowerCase()} nonce=ad8af3d3d52d59abc3676a5608ad0907`,
    ...over,
  };
}

export function rawVerifiedClaim(over = {}, now = Date.now()) {
  return rawClaim(
    {
      id: 2,
      domain: "example.org",
      state: "VERIFIED",
      check_count: 1,
      last_status: "VERIFIED",
      last_reason: "ok",
      last_method: "file",
      last_body_sha256: "a".repeat(64),
      first_verified_at: iso(now - H),
      last_verified_at: iso(now - H),
      fresh_until: iso(now + 719 * H),
      fresh: true,
      is_owner: true,
      ...over,
    },
    now,
  );
}

export function rawCheck(over = {}, now = Date.now()) {
  return {
    n: 1,
    at: iso(now - 2 * H),
    by: OWNER,
    status: "NOT_FOUND",
    reason: "http_404",
    method: "",
    address: "",
    nonce: "",
    body_sha256: "",
    http_status: 404,
    state_before: "PENDING",
    state_after: "PENDING",
    claim_id: 1,
    domain: "github.com",
    fresh_until: "",
    ...over,
  };
}

export function rawStats(over = {}) {
  return {
    claims: 1,
    checks: 1,
    checks_verified: 0,
    checks_mismatch: 0,
    checks_not_found: 1,
    checks_unreadable: 0,
    owned_domains: 0,
    transfers: 0,
    revocations: 0,
    releases: 0,
    ...over,
  };
}

export function rawConfig(over = {}) {
  return {
    chain_id: 61999,
    proof_ttl_hours: 720,
    claim_ttl_hours: 72,
    dns_fallback: true,
    well_known_path: "/.well-known/genlayer-proof.txt",
    dns_prefix: "_genlayer.",
    doh_url: "https://dns.google/resolve?name={name}&type=TXT",
    min_check_interval_s: 300,
    min_claim_interval_s: 60,
    max_open_per_address: 20,
    max_pending_per_domain: 10,
    max_body_bytes: 16384,
    claim_history_limit: 20,
    domain_history_limit: 30,
    ...over,
  };
}

export function rawDomain(over = {}, now = Date.now()) {
  return {
    domain: "example.org",
    valid_name: true,
    owner: OWNER,
    owner_claim: rawVerifiedClaim(over.owner_claim, now),
    open_claims: [2],
    history: [{ event: "VERIFIED", claim_id: 2, address: OWNER.toLowerCase(), at: iso(now - H) }],
    ...over,
  };
}
