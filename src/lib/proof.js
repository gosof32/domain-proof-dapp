// Reads, formatting, claim rules and form validation, mirrored from
// contracts/domain_proof.py (gosof32/genlayer-domain-proof) so the UI only
// offers actions the contract will accept. Everything here is pure except the
// read* helpers, which take an already-created genlayer-js client.

// ---------- contract constants (keep in sync with domain_proof.py)

export const CLAIM_STATES = ["PENDING", "VERIFIED", "REVOKED", "SUPERSEDED", "RELEASED"];
export const FINAL_STATES = ["REVOKED", "SUPERSEDED", "RELEASED"];
export const CHECK_STATUSES = ["VERIFIED", "MISMATCH", "NOT_FOUND", "UNREADABLE"];
export const CHECK_METHODS = ["file", "dns", ""];
export const CHECK_REASONS = [
  "ok", "address_mismatch", "nonce_mismatch", "chain_mismatch", "domain_mismatch",
  "http_404", "http_410", "html", "no_proof_fields", "dns_nxdomain", "dns_no_record",
  "http_error", "fetch_failed", "too_large", "not_utf8", "binary", "ambiguous",
  "bad_address", "bad_nonce", "bad_chain", "incomplete", "dns_error", "dns_bad_json",
];
export const WELL_KNOWN_PATH = "/.well-known/genlayer-proof.txt";
export const DNS_PREFIX = "_genlayer.";
export const MIN_CHECK_INTERVAL_S = 300; // one verify/recheck per 5 minutes per claim
export const MIN_CLAIM_INTERVAL_S = 60; // one new claim per minute per address
export const MAX_OPEN_PER_ADDRESS = 20;
export const MAX_PENDING_PER_DOMAIN = 10;
export const MAX_CLAIMS = 100000;
export const CLAIM_HISTORY_LIMIT = 20;
export const DOMAIN_HISTORY_LIMIT = 30;
export const MAX_BODY_BYTES = 16384;
export const MAX_DOMAIN_LEN = 253;

// The reference deployment's constructor values (verified live via get_config
// on 2026-11-30). The smoke test asserts these.
export const EXPECTED_CONFIG = {
  chain_id: 61999,
  proof_ttl_hours: 720,
  claim_ttl_hours: 72,
  dns_fallback: true,
};

// What the live no-domain test of 2026-11-30 recorded (see README).
// Stats only grow, so the smoke test asserts lower bounds, not equality.
export const EXPECTED_MIN_STATS = {
  claims: 1,
  checks: 1,
  checks_not_found: 1,
  owned_domains: 0,
};

// One-click fill-in for the claim form: the negative example anyone can run
// without owning a domain (claim github.com, then verify → NOT_FOUND/http_404).
export const EXAMPLES = {
  github: { domain: "github.com", note: "Negative example: claim it, verify it, expect NOT_FOUND / http_404 (real 404)." },
  example: { domain: "example.org", note: "Template: replace with a domain you control, publish the proof file, then verify." },
};

// ---------- formatting

export function fmtTs(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso) : d.toLocaleString();
}

export function shortAddr(a) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
}

// genlayer-js read results can contain BigInt (u256) and Map values.
// Convert them to plain JSON-safe values before rendering or stringifying.
export function plain(v) {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Map) return Object.fromEntries([...v.entries()].map(([k, x]) => [k, plain(x)]));
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
}

// ---------- text for claim states and check statuses

export const STATE_TEXT = {
  PENDING: "Claim open — the proof file has not been verified yet",
  VERIFIED: "Verified — this claim owns the domain",
  REVOKED: "Revoked — the proof was removed or changed",
  SUPERSEDED: "Superseded — a newer verified claim owns the domain",
  RELEASED: "Released — withdrawn by the claimant",
};

export const STATE_TONE = {
  PENDING: "warn",
  VERIFIED: "good",
  REVOKED: "bad",
  SUPERSEDED: "mute",
  RELEASED: "mute",
};

export const STATUS_TEXT = {
  VERIFIED: "The proof names this claim's address and nonce",
  MISMATCH: "A well-formed proof, but for another address / nonce / chain / domain",
  NOT_FOUND: "No proof file (404/410, HTML, or no proof fields) and no DNS record",
  UNREADABLE: "The proof could not be read — recorded only, never revokes",
};

export const STATUS_TONE = {
  VERIFIED: "good",
  MISMATCH: "bad",
  NOT_FOUND: "warn",
  UNREADABLE: "mute",
};

export const isFinalState = (s) => FINAL_STATES.includes(s);

// ---------- reads (client is a genlayer-js client; address is the contract)

export async function readContract(client, address, functionName, args = []) {
  const raw = await client.readContract({ address, functionName, args, stateStatus: "accepted" });
  return plain(raw);
}

export const readStats = (client, address) => readContract(client, address, "get_stats", []);
export const readConfig = (client, address) => readContract(client, address, "get_config", []);
export const readClaim = (client, address, id) => readContract(client, address, "get_claim", [id]);
export const readClaimHistory = (client, address, id) => readContract(client, address, "get_claim_history", [id]);
export const listClaims = (client, address, offset = 0, limit = 10) =>
  readContract(client, address, "list_claims", [offset, limit]);
export const readDomain = (client, address, domain) => readContract(client, address, "get_domain", [domain]);
export const ownerOf = (client, address, domain) => readContract(client, address, "owner_of", [domain]);
export const isVerified = (client, address, domain, addr, maxAgeHours) =>
  readContract(client, address, "is_verified", [domain, addr, maxAgeHours]);
export const domainsOf = (client, address, addr) => readContract(client, address, "domains_of", [addr]);
export const claimsOf = (client, address, addr) => readContract(client, address, "claims_of", [addr]);
export const checkDomainName = (client, address, domain) =>
  readContract(client, address, "check_domain_name", [domain]);

// Load everything the claim detail needs: the claim plus its check history.
export async function readClaimDetail(client, address, id) {
  const [claim, history] = await Promise.all([
    readClaim(client, address, id),
    readClaimHistory(client, address, id),
  ]);
  return { claim, history };
}

// ---------- claim rules (mirror the contract's guards)

export function isClaimant(claim, account) {
  return Boolean(account && claim?.claimant && String(claim.claimant).toLowerCase() === String(account).toLowerCase());
}

// Next time a verify/recheck is allowed for this claim (5 min after the last check).
export function nextCheckAt(claim, intervalS = MIN_CHECK_INTERVAL_S) {
  if (!claim?.last_checked_at) return null;
  return new Date(claim.last_checked_at).getTime() + intervalS * 1000;
}

export function checkAllowed(claim, now = Date.now(), intervalS = MIN_CHECK_INTERVAL_S) {
  const next = nextCheckAt(claim, intervalS);
  return { allowed: next === null || now >= next, nextAt: next };
}

// The claim write returns a dict; the receipt's returnValue carries it as a
// JSON string (tx.js stringifies non-string payloads). Parse it back, or null.
export function parseClaimReturn(value) {
  if (!value) return null;
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

// ---------- validation (mirrors _domain_error / _normalize_domain in
// domain_proof.py — same messages, same order, so the UI rejects exactly
// what the contract would reject)

const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const TLD_RE = /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/;
const RESERVED_SUFFIXES = [
  "localhost", "local", "internal", "intranet", "lan", "home", "corp", "test", "example",
  "invalid", "onion", "arpa", "localdomain", "home.arpa",
];
const FORBIDDEN_CHARS = [
  ["[", "IPv6 literal"], ["/", "path"], ["?", "query"], ["#", "fragment"], ["@", "user info"],
  [":", "port"], ["\\", "backslash"], ["*", "wildcard"], ["_", "underscore"],
];

export function normalizeDomain(raw) {
  let s = String(raw ?? "").trim().toLowerCase();
  if (s.endsWith(".") && !s.endsWith("..")) s = s.slice(0, -1);
  return s;
}

// Returns "" when the domain is acceptable, else the contract's message.
// Punycode labels get a light check here (non-empty, ASCII alnum/hyphen);
// the contract enforces the full decode-and-round-trip rule on-chain.
export function domainError(raw) {
  const s = normalizeDomain(raw);
  if (!s) return "domain is empty";
  if (s.length > MAX_DOMAIN_LEN) return "domain is too long";
  if (!/^[\x00-\x7F]*$/.test(s)) return "domain must be ASCII; write internationalized names in punycode (xn--...)";
  if (s.includes("://")) return "give a bare domain, not a URL (no scheme)";
  for (const [ch, what] of FORBIDDEN_CHARS) {
    if (s.includes(ch)) return `domain must not contain a ${what} ('${ch}')`;
  }
  if (/\s/.test(s)) return "domain must not contain whitespace";
  const labels = s.split(".");
  if (labels.length < 2) return "domain needs at least two labels (e.g. example.com)";
  for (const lab of labels) {
    if (!lab) return "domain has an empty label";
    if (!LABEL_RE.test(lab)) return `invalid domain label: ${lab.slice(0, 63)}`;
    if (lab.slice(2, 4) === "--" && !lab.startsWith("xn--")) return `label uses the reserved '--' form: ${lab.slice(0, 63)}`;
    if (lab.startsWith("xn--") && !/^xn--[a-z0-9-]{1,59}$/.test(lab)) {
      return `invalid punycode label: ${lab.slice(0, 63)}`;
    }
  }
  if (labels.every((lab) => /^\d+$/.test(lab))) return "IP addresses are not domains";
  if (!TLD_RE.test(labels[labels.length - 1])) return "top-level label must be letters or punycode";
  for (const suf of RESERVED_SUFFIXES) {
    if (s === suf || s.endsWith(`.${suf}`)) return `special-use / non-public domain: .${suf}`;
  }
  return "";
}

export function validateDomain(raw) {
  const err = domainError(raw);
  if (err) throw new Error(err);
  return normalizeDomain(raw);
}

export function validateAddress(addr) {
  if (!/^0x[0-9a-fA-F]{40}$/.test(String(addr ?? "").trim())) {
    throw new Error("Address must be a 0x address (40 hex characters).");
  }
  return String(addr).trim();
}

export function validateClaimId(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1) throw new Error("Claim ID must be a whole number of 1 or more.");
  return n;
}

export function validateMaxAge(hours) {
  const n = Number(hours);
  if (!Number.isInteger(n) || n < 0) throw new Error("Max age must be a whole number of hours, 0 or more (0 = the contract TTL).");
  return n;
}
