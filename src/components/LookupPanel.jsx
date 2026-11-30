import { useState } from "react";
import CopyButton from "./CopyButton.jsx";
import { STATE_TEXT, fmtTs, shortAddr, validateAddress, validateClaimId, validateDomain, validateMaxAge } from "../lib/proof.js";

// Read-only lookups against the contract: is_verified / owner_of / domains_of /
// claims_of / get_claim / get_domain / get_claim_history, plus a recent-claims
// list (list_claims). No wallet needed for any of these.
const MODES = [
  { key: "verified", label: "Is verified?" },
  { key: "owner", label: "Owner of domain" },
  { key: "domains", label: "Domains of address" },
  { key: "claims", label: "Claims of address" },
  { key: "claim", label: "Claim by ID" },
  { key: "domain", label: "Domain record" },
  { key: "history", label: "Claim history" },
];

export default function LookupPanel({ lookups, busy }) {
  const [mode, setMode] = useState("verified");
  const [domain, setDomain] = useState("");
  const [address, setAddress] = useState("");
  const [maxAge, setMaxAge] = useState(24);
  const [claimId, setClaimId] = useState(1);
  const [result, setResult] = useState(null); // { data } | { error: string }
  const [recent, setRecent] = useState(null); // { claims } | { error: string }

  const submit = async (ev) => {
    ev.preventDefault();
    setResult(null);
    try {
      let data;
      if (mode === "verified") {
        const d = validateDomain(domain);
        const a = validateAddress(address);
        const h = validateMaxAge(maxAge);
        data = await lookups.isVerified(d, a, h);
        setResult({ data, text: data ? "YES — verified" : "NO — not verified" });
      } else if (mode === "owner") {
        const d = validateDomain(domain);
        data = await lookups.ownerOf(d);
        setResult({ data, text: data ? `Owner: ${data}` : "No verified owner." });
      } else if (mode === "domains") {
        const a = validateAddress(address);
        data = await lookups.domainsOf(a);
        setResult({ data });
      } else if (mode === "claims") {
        const a = validateAddress(address);
        data = await lookups.claimsOf(a);
        setResult({ data });
      } else if (mode === "claim") {
        const id = validateClaimId(claimId);
        data = await lookups.getClaim(id);
        setResult({ data });
      } else if (mode === "domain") {
        const d = validateDomain(domain);
        data = await lookups.getDomain(d);
        setResult({ data });
      } else {
        const id = validateClaimId(claimId);
        data = await lookups.getClaimHistory(id);
        setResult({ data });
      }
    } catch (e) {
      setResult({ error: e?.message || String(e) });
    }
  };

  const loadRecent = async () => {
    setRecent(null);
    try {
      const claims = await lookups.listClaims(0, 10);
      setRecent({ claims });
    } catch (e) {
      setRecent({ error: e?.message || String(e) });
    }
  };

  return (
    <section className="card" id="lookup-card">
      <h2>3 · Look up</h2>
      <p className="muted">
        Ask the contract what it knows — no wallet needed. <code>is_verified</code> is the one-line check other
        contracts and apps build on: true only if the address is the domain&rsquo;s active owner and was verified
        within the given hours (0 = the contract TTL).
      </p>
      <div className="row">
        {MODES.map((m) => (
          <button
            key={m.key}
            type="button"
            className={`btn small${mode === m.key ? " primary" : ""}`}
            onClick={() => {
              setMode(m.key);
              setResult(null);
            }}
          >
            {m.label}
          </button>
        ))}
      </div>
      <form className="row" onSubmit={submit}>
        {(mode === "verified" || mode === "owner" || mode === "domain") && (
          <label>
            Domain
            <input type="text" placeholder="example.org" value={domain} onChange={(ev) => setDomain(ev.target.value)} required />
          </label>
        )}
        {(mode === "verified" || mode === "domains" || mode === "claims") && (
          <label>
            Address
            <input type="text" placeholder="0x…" value={address} onChange={(ev) => setAddress(ev.target.value)} required />
          </label>
        )}
        {mode === "verified" && (
          <label>
            Max age (hours, 0 = TTL)
            <input type="number" min="0" value={maxAge} onChange={(ev) => setMaxAge(ev.target.value)} required />
          </label>
        )}
        {(mode === "claim" || mode === "history") && (
          <label>
            Claim ID
            <input type="number" min="1" value={claimId} onChange={(ev) => setClaimId(ev.target.value)} required />
          </label>
        )}
        <button type="submit" className="btn primary" disabled={busy}>
          Look up
        </button>
      </form>
      {result?.error ? (
        <div className="status error">{result.error}</div>
      ) : result ? (
        <div className="status info">
          {result.text ? <p><b>{result.text}</b></p> : null}
          <pre className="proof">{JSON.stringify(result.data, null, 2)}</pre>
        </div>
      ) : null}

      <h3>Recent claims</h3>
      <p className="muted small">
        The newest claims on the registry (<code>list_claims</code>, first 10). Claim #1 is the live test from
        2026-11-30: <code>github.com</code>, still <code>PENDING</code> — its verify returned{" "}
        <code>NOT_FOUND / http_404</code>.
      </p>
      <button type="button" className="btn" onClick={loadRecent} disabled={busy}>
        Load recent claims
      </button>
      {recent?.error ? (
        <div className="status error">{recent.error}</div>
      ) : recent ? (
        <table className="tbl">
          <thead>
            <tr>
              <th>ID</th>
              <th>Domain</th>
              <th>Claimant</th>
              <th>State</th>
              <th>Last check</th>
            </tr>
          </thead>
          <tbody>
            {recent.claims.map((c) => (
              <tr key={c.id}>
                <td>#{String(c.id)}</td>
                <td>{c.domain}</td>
                <td>
                  {shortAddr(c.claimant)} <CopyButton text={c.claimant} label="Copy" />
                </td>
                <td>
                  <span className={`badge st-${c.state}`}>{c.state}</span>{" "}
                  <span className="muted small">{STATE_TEXT[c.state] ?? ""}</span>
                </td>
                <td>
                  {c.last_status ? `${c.last_status} (${c.last_reason || ""}) · ${fmtTs(c.last_checked_at)}` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
