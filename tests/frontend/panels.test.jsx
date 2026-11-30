import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import ClaimPanel from "../../src/components/ClaimPanel.jsx";
import VerifyPanel from "../../src/components/VerifyPanel.jsx";
import LookupPanel from "../../src/components/LookupPanel.jsx";
import StatsPanel from "../../src/components/StatsPanel.jsx";
import { OWNER, rawCheck, rawClaim, rawConfig, rawStats } from "./fixtures.js";

const CONTRACT = "0xB086aa47e3c370C595E72474b001f7b5a4e4F71b";

describe("StatsPanel", () => {
  it("renders stats and config", () => {
    render(<StatsPanel stats={rawStats()} config={rawConfig()} error="" />);
    expect(screen.getByText("Registry stats")).toBeInTheDocument();
    expect(screen.getByText("owned domains")).toBeInTheDocument();
    expect(screen.getByText(/proof fresh for 720h/)).toBeInTheDocument();
  });
  it("renders the error state", () => {
    render(<StatsPanel stats={null} config={null} error="boom" />);
    expect(screen.getByText(/Could not load stats: boom/)).toBeInTheDocument();
  });
});

describe("ClaimPanel", () => {
  it("rejects a URL with the contract's message and never calls onClaim", async () => {
    const onClaim = vi.fn();
    const checkDomainName = vi.fn();
    render(
      <ClaimPanel onClaim={onClaim} checkDomainName={checkDomainName} readClient={{}} contractAddress={CONTRACT} busy={false} />,
    );
    fireEvent.change(screen.getByPlaceholderText("example.org"), { target: { value: "https://example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Claim domain" }));
    expect(await screen.findByText("give a bare domain, not a URL (no scheme)")).toBeInTheDocument();
    expect(onClaim).not.toHaveBeenCalled();
    expect(checkDomainName).not.toHaveBeenCalled();
  });

  it("dry-runs check_domain_name, claims, and shows the proof text to publish", async () => {
    const claim = {
      claim_id: 2,
      domain: "example.org",
      nonce: "b".repeat(32),
      nonce_expires_at: "2026-12-03T14:06:35Z",
      file_url: "https://example.org/.well-known/genlayer-proof.txt",
      file_body: `address=${OWNER.toLowerCase()}\nnonce=${"b".repeat(32)}\nchain=61999\ndomain=example.org\n`,
      dns_name: "_genlayer.example.org",
      dns_txt: `genlayer-proof address=${OWNER.toLowerCase()} nonce=${"b".repeat(32)}`,
    };
    const onClaim = vi.fn(async () => ({ hash: "0xabc", returnValue: JSON.stringify(claim) }));
    const checkDomainName = vi.fn(async () => ({ domain: "example.org", ok: true, error: "" }));
    render(
      <ClaimPanel onClaim={onClaim} checkDomainName={checkDomainName} readClient={{}} contractAddress={CONTRACT} busy={false} />,
    );
    fireEvent.change(screen.getByPlaceholderText("example.org"), { target: { value: "example.org" } });
    fireEvent.click(screen.getByRole("button", { name: "Claim domain" }));
    expect(await screen.findByText(/Claim #2/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`nonce=${"b".repeat(32)}`))).toBeInTheDocument();
    expect(checkDomainName).toHaveBeenCalledWith({}, CONTRACT, "example.org");
    expect(onClaim).toHaveBeenCalledWith("example.org");
  });

  it("shows the dry-run rejection when the contract says the name is bad", async () => {
    const onClaim = vi.fn();
    const checkDomainName = vi.fn(async () => ({ domain: "foo.test", ok: false, error: "special-use / non-public domain: .test" }));
    render(
      <ClaimPanel onClaim={onClaim} checkDomainName={checkDomainName} readClient={{}} contractAddress={CONTRACT} busy={false} />,
    );
    fireEvent.change(screen.getByPlaceholderText("example.org"), { target: { value: "foo.test" } });
    fireEvent.click(screen.getByRole("button", { name: "Claim domain" }));
    expect(await screen.findByText("special-use / non-public domain: .test")).toBeInTheDocument();
    expect(onClaim).not.toHaveBeenCalled();
  });
});

describe("VerifyPanel", () => {
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  it("verifies and shows the check result", async () => {
    const check = rawCheck({ status: "VERIFIED", reason: "ok", method: "file", state_before: "PENDING", state_after: "VERIFIED" });
    render(
      <VerifyPanel
        onVerify={vi.fn(async () => check)}
        onRecheck={vi.fn()}
        onRelease={vi.fn()}
        onLoadClaim={vi.fn(async () => rawClaim({ last_checked_at: twoHoursAgo }))}
        busy={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("VERIFIED")).toBeInTheDocument();
    expect(screen.getByText(/PENDING → VERIFIED/)).toBeInTheDocument();
  });

  it("blocks a verify inside the 5-minute window with the next allowed time", async () => {
    const onVerify = vi.fn();
    render(
      <VerifyPanel
        onVerify={onVerify}
        onRecheck={vi.fn()}
        onRelease={vi.fn()}
        onLoadClaim={vi.fn(async () => rawClaim({ last_checked_at: new Date().toISOString() }))}
        busy={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText(/One check per 5 minutes per claim/)).toBeInTheDocument();
    expect(onVerify).not.toHaveBeenCalled();
  });
});

describe("LookupPanel", () => {
  it("answers is_verified YES and NO", async () => {
    const lookups = {
      isVerified: vi.fn(async () => true),
      ownerOf: vi.fn(),
      domainsOf: vi.fn(),
      claimsOf: vi.fn(),
      getClaim: vi.fn(),
      getDomain: vi.fn(),
      getClaimHistory: vi.fn(),
      listClaims: vi.fn(),
    };
    render(<LookupPanel lookups={lookups} busy={false} />);
    fireEvent.change(screen.getByPlaceholderText("example.org"), { target: { value: "example.org" } });
    fireEvent.change(screen.getByPlaceholderText("0x…"), { target: { value: OWNER } });
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByText("YES — verified")).toBeInTheDocument();
    expect(lookups.isVerified).toHaveBeenCalledWith("example.org", OWNER, 24);
  });

  it("loads recent claims and shows claim #1 PENDING", async () => {
    const lookups = {
      isVerified: vi.fn(),
      ownerOf: vi.fn(),
      domainsOf: vi.fn(),
      claimsOf: vi.fn(),
      getClaim: vi.fn(),
      getDomain: vi.fn(),
      getClaimHistory: vi.fn(),
      listClaims: vi.fn(async () => [rawClaim()]),
    };
    render(<LookupPanel lookups={lookups} busy={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Load recent claims" }));
    expect(await screen.findByText("github.com")).toBeInTheDocument();
    expect(screen.getByText("PENDING")).toBeInTheDocument();
  });
});
