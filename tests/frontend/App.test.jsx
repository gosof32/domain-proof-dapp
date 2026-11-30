import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// genlayer-js is not installed in this environment (see README); mock it so the
// App module loads. All chain calls are stubbed through props anyway.
vi.mock("genlayer-js", () => ({ createClient: vi.fn() }));
vi.mock("genlayer-js/chains", () => ({ studionet: { id: 61999, name: "studionet" } }));

import App from "../../src/App.jsx";
import { CONTRACT_ADDRESS } from "../../src/config.js";
import { OWNER, rawCheck, rawClaim, rawConfig, rawStats } from "./fixtures.js";

function stubs(over = {}) {
  const writeTx = vi.fn(async ({ onUpdate, functionName, args }) => {
    let returnValue;
    if (functionName === "claim") {
      returnValue = JSON.stringify({
        claim_id: 2,
        domain: args[0],
        nonce: "b".repeat(32),
        nonce_expires_at: "2026-12-03T14:06:35Z",
        file_url: `https://${args[0]}/.well-known/genlayer-proof.txt`,
        file_body: `address=${OWNER.toLowerCase()}\nnonce=${"b".repeat(32)}\nchain=61999\ndomain=${args[0]}\n`,
        dns_name: `_genlayer.${args[0]}`,
        dns_txt: `genlayer-proof address=${OWNER.toLowerCase()} nonce=${"b".repeat(32)}`,
      });
    } else if (functionName === "verify" || functionName === "recheck") {
      returnValue = JSON.stringify(
        rawCheck({ status: "VERIFIED", reason: "ok", method: "file", state_before: "PENDING", state_after: "VERIFIED" }),
      );
    } else {
      returnValue = JSON.stringify({ claim_id: args[0], state: "RELEASED" });
    }
    const result = { status: "FINALIZED", consensus: "MAJORITY_AGREE", execution: "SUCCESS", ok: true, returnValue };
    onUpdate?.({ phase: "signing" });
    onUpdate?.({ phase: "pending", hash: "0xabc" });
    onUpdate?.({ phase: "finalized", hash: "0xabc", result });
    return { hash: "0xabc", result };
  });
  return {
    readStats: vi.fn().mockResolvedValue(rawStats()),
    readConfig: vi.fn().mockResolvedValue(rawConfig()),
    readClaim: vi.fn(async (client, address, id) => rawClaim({ id })),
    checkDomainName: vi.fn(async (client, address, domain) => ({ domain, ok: true, error: "" })),
    isVerified: vi.fn(async () => true),
    ownerOf: vi.fn(async () => OWNER),
    domainsOf: vi.fn(async () => []),
    claimsOf: vi.fn(async () => [rawClaim()]),
    getClaimHistory: vi.fn(async () => [rawCheck()]),
    readDomain: vi.fn(async () => ({ domain: "example.org", valid_name: true, owner: "", owner_claim: {}, open_claims: [], history: [] })),
    listClaims: vi.fn(async () => [rawClaim()]),
    connect: vi.fn(async () => ({ address: OWNER, client: {}, provider: null })),
    writeTx,
    readClient: {},
    ...over,
  };
}

describe("App", () => {
  it("renders the header, contract address and SDK-ready banner", async () => {
    render(<App {...stubs()} />);
    expect(screen.getByText("Domain Proof")).toBeInTheDocument();
    expect(screen.getAllByText(CONTRACT_ADDRESS).length).toBeGreaterThan(0);
    expect(await screen.findByText(/SDK ready/)).toBeInTheDocument();
  });

  it("renders registry stats and config", async () => {
    render(<App {...stubs()} />);
    expect(await screen.findByText("owned domains")).toBeInTheDocument();
    expect(screen.getByText(/proof fresh for 720h/)).toBeInTheDocument();
  });

  it("connects a wallet", async () => {
    const s = stubs();
    render(<App {...s} />);
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    expect(await screen.findByText("0x23b9…957e")).toBeInTheDocument();
    expect(s.connect).toHaveBeenCalled();
  });

  it("claims a domain end to end and shows the proof text", async () => {
    const s = stubs();
    render(<App {...s} />);
    // Two "example.org" inputs exist (claim form first, lookup form second).
    fireEvent.change(screen.getAllByPlaceholderText("example.org")[0], { target: { value: "example.org" } });
    // Connect first: writes need a wallet.
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    await screen.findByText("0x23b9…957e");
    fireEvent.click(screen.getByRole("button", { name: "Claim domain" }));
    expect(await screen.findByText(/Claim #2/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`nonce=${"b".repeat(32)}`))).toBeInTheDocument();
    expect(s.writeTx).toHaveBeenCalledWith(expect.objectContaining({ functionName: "claim", args: ["example.org"] }));
  });

  it("verifies a claim and shows VERIFIED", async () => {
    const s = stubs();
    render(<App {...s} />);
    fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));
    await screen.findByText("0x23b9…957e");
    fireEvent.click(screen.getByRole("button", { name: "Verify" }));
    expect(await screen.findByText("VERIFIED")).toBeInTheDocument();
    expect(s.writeTx).toHaveBeenCalledWith(expect.objectContaining({ functionName: "verify", args: [1] }));
  });

  it("answers is_verified from the lookup panel", async () => {
    const s = stubs();
    render(<App {...s} />);
    // The lookup form's domain input is the second "example.org" placeholder.
    fireEvent.change(screen.getAllByPlaceholderText("example.org")[1], { target: { value: "example.org" } });
    fireEvent.change(screen.getByPlaceholderText("0x…"), { target: { value: OWNER } });
    fireEvent.click(screen.getByRole("button", { name: "Look up" }));
    expect(await screen.findByText("YES — verified")).toBeInTheDocument();
    expect(s.isVerified).toHaveBeenCalledWith({}, CONTRACT_ADDRESS, "example.org", OWNER, 24);
  });
});
