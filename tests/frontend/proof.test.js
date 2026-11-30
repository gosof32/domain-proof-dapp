import { describe, expect, it } from "vitest";
import {
  CHECK_STATUSES,
  CLAIM_STATES,
  EXPECTED_CONFIG,
  STATE_TEXT,
  STATUS_TEXT,
  checkAllowed,
  domainError,
  fmtTs,
  isClaimant,
  isFinalState,
  nextCheckAt,
  normalizeDomain,
  parseClaimReturn,
  plain,
  shortAddr,
  validateAddress,
  validateClaimId,
  validateDomain,
  validateMaxAge,
} from "../../src/lib/proof.js";
import { OUTSIDER, OWNER, rawClaim } from "./fixtures.js";

describe("plain", () => {
  it("stringifies BigInt and converts Maps, recursively", () => {
    expect(plain(10n)).toBe("10");
    expect(plain(new Map([["a", 1n]]))).toEqual({ a: "1" });
    expect(plain({ x: [1n, new Map([["y", 2n]])], z: "s" })).toEqual({ x: ["1", { y: "2" }], z: "s" });
    expect(plain(null)).toBe(null);
    expect(plain("a")).toBe("a");
  });
});

describe("fmtTs / shortAddr", () => {
  it("formats an ISO timestamp and passes empty through as —", () => {
    expect(fmtTs("2026-11-30T14:06:35Z")).toContain("2026");
    expect(fmtTs("")).toBe("—");
    expect(fmtTs("not-a-date")).toBe("not-a-date");
  });
  it("shortens an address", () => {
    expect(shortAddr(OWNER)).toBe("0x23b9…957e");
    expect(shortAddr("")).toBe("");
  });
});

describe("normalizeDomain / domainError (mirrors _domain_error)", () => {
  it("normalizes case, whitespace and one trailing root dot", () => {
    expect(normalizeDomain("  EXAMPLE.ORG. ")).toBe("example.org");
    expect(normalizeDomain("github.com")).toBe("github.com");
  });
  it("accepts ordinary public domains", () => {
    expect(domainError("example.org")).toBe("");
    expect(domainError("github.com")).toBe("");
    expect(domainError("sub.example.co.uk")).toBe("");
    expect(domainError("xn--nxasmq6b.org")).toBe("");
  });
  it("rejects empty and too-long names", () => {
    expect(domainError("")).toBe("domain is empty");
    expect(domainError(`${"a".repeat(250)}.com`)).toBe("domain is too long");
  });
  it("rejects URLs with the contract's own message", () => {
    expect(domainError("https://localhost:8080/x")).toBe("give a bare domain, not a URL (no scheme)");
    expect(domainError("https://example.org")).toBe("give a bare domain, not a URL (no scheme)");
  });
  it("rejects non-ASCII, IPs, and single labels", () => {
    expect(domainError("münchen.de")).toBe(
      "domain must be ASCII; write internationalized names in punycode (xn--...)",
    );
    expect(domainError("127.0.0.1")).toBe("IP addresses are not domains");
    expect(domainError("foo")).toBe("domain needs at least two labels (e.g. example.com)");
  });
  it("rejects forbidden characters with the contract's messages", () => {
    expect(domainError("foo_bar.com")).toBe("domain must not contain a underscore ('_')");
    expect(domainError("foo:8080.com")).toBe("domain must not contain a port (':')");
    expect(domainError("foo/bar.com")).toBe("domain must not contain a path ('/')");
    expect(domainError("foo bar.com")).toBe("domain must not contain whitespace");
    expect(domainError("foo?x=1.com")).toBe("domain must not contain a query ('?')");
  });
  it("rejects bad labels, short TLDs and special-use suffixes", () => {
    expect(domainError("foo..com")).toBe("domain has an empty label");
    expect(domainError("-bad.com")).toBe("invalid domain label: -bad");
    expect(domainError("foo.c")).toBe("top-level label must be letters or punycode");
    expect(domainError("foo.test")).toBe("special-use / non-public domain: .test");
    expect(domainError("localhost")).toBe("domain needs at least two labels (e.g. example.com)");
    expect(domainError("foo.localhost")).toBe("special-use / non-public domain: .localhost");
    expect(domainError("foo.example")).toBe("special-use / non-public domain: .example");
  });
  it("validateDomain throws the contract message and returns the normalized name", () => {
    expect(validateDomain("  EXAMPLE.ORG ")).toBe("example.org");
    expect(() => validateDomain("https://example.org")).toThrow("give a bare domain, not a URL (no scheme)");
  });
});

describe("validateAddress / validateClaimId / validateMaxAge", () => {
  it("accepts a 0x address, rejects the rest", () => {
    expect(validateAddress(OWNER)).toBe(OWNER);
    expect(() => validateAddress("0x123")).toThrow("40 hex characters");
    expect(() => validateAddress("not-an-address")).toThrow("40 hex characters");
  });
  it("claim IDs are whole numbers of 1 or more", () => {
    expect(validateClaimId("3")).toBe(3);
    expect(validateClaimId(1)).toBe(1);
    expect(() => validateClaimId(0)).toThrow("1 or more");
    expect(() => validateClaimId(1.5)).toThrow("1 or more");
    expect(() => validateClaimId("abc")).toThrow("1 or more");
  });
  it("max age is whole hours, 0 or more", () => {
    expect(validateMaxAge(0)).toBe(0);
    expect(validateMaxAge(24)).toBe(24);
    expect(() => validateMaxAge(-1)).toThrow("0 or more");
    expect(() => validateMaxAge(1.5)).toThrow("0 or more");
  });
});

describe("claim rules", () => {
  it("isFinalState matches the contract's FINAL_STATES", () => {
    expect(CLAIM_STATES).toEqual(["PENDING", "VERIFIED", "REVOKED", "SUPERSEDED", "RELEASED"]);
    expect(isFinalState("REVOKED")).toBe(true);
    expect(isFinalState("SUPERSEDED")).toBe(true);
    expect(isFinalState("RELEASED")).toBe(true);
    expect(isFinalState("PENDING")).toBe(false);
    expect(isFinalState("VERIFIED")).toBe(false);
  });
  it("isClaimant compares case-insensitively", () => {
    expect(isClaimant(rawClaim(), OWNER.toLowerCase())).toBe(true);
    expect(isClaimant(rawClaim(), OUTSIDER)).toBe(false);
    expect(isClaimant(rawClaim(), null)).toBe(false);
  });
  it("checkAllowed enforces the 5-minute per-claim interval", () => {
    const now = Date.now();
    expect(checkAllowed(rawClaim({ last_checked_at: "" }), now).allowed).toBe(true);
    expect(nextCheckAt(rawClaim({ last_checked_at: "" }))).toBe(null);
    const justChecked = rawClaim({ last_checked_at: new Date(now).toISOString() });
    expect(checkAllowed(justChecked, now).allowed).toBe(false);
    const old = rawClaim({ last_checked_at: new Date(now - 6 * 60 * 1000).toISOString() });
    expect(checkAllowed(old, now).allowed).toBe(true);
  });
  it("every state and status has text", () => {
    for (const s of CLAIM_STATES) expect(STATE_TEXT[s]).toBeTruthy();
    for (const s of CHECK_STATUSES) expect(STATUS_TEXT[s]).toBeTruthy();
  });
  it("EXPECTED_CONFIG matches the live deployment", () => {
    expect(EXPECTED_CONFIG).toEqual({ chain_id: 61999, proof_ttl_hours: 720, claim_ttl_hours: 72, dns_fallback: true });
  });
});

describe("parseClaimReturn", () => {
  it("parses the receipt's JSON return value, passes objects through, nulls garbage", () => {
    const obj = { claim_id: 1, domain: "github.com" };
    expect(parseClaimReturn(JSON.stringify(obj))).toEqual(obj);
    expect(parseClaimReturn(obj)).toEqual(obj);
    expect(parseClaimReturn("not json")).toBe(null);
    expect(parseClaimReturn("")).toBe(null);
    expect(parseClaimReturn(null)).toBe(null);
    expect(parseClaimReturn("5")).toBe(null);
  });
});
