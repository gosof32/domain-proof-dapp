import { useState } from "react";
import { STATUS_TEXT, checkAllowed, validateClaimId } from "../lib/proof.js";

// Verify (or recheck / release) a claim. verify() makes every validator
// fetch the proof file itself; the binding is stored only if they all see
// the same proof. At most one check per 5 minutes per claim — the UI shows
// the next allowed time, and the contract's [TOO_SOON] error is surfaced
// if the limit is hit anyway.
export default function VerifyPanel({ onVerify, onRecheck, onRelease, onLoadClaim, busy }) {
  const [claimId, setClaimId] = useState(1);
  const [result, setResult] = useState(null); // { check } | { released } | { error: string }
  const [lastClaim, setLastClaim] = useState(null);

  const run = async (kind) => {
    setResult(null);
    let id;
    try {
      id = validateClaimId(claimId);
    } catch (e) {
      setResult({ error: e?.message || String(e) });
      return;
    }
    try {
      if (kind === "verify") {
        const claim = await onLoadClaim(id);
        setLastClaim(claim);
        const { allowed, nextAt } = checkAllowed(claim);
        if (!allowed) {
          setResult({ error: `One check per 5 minutes per claim — next check allowed at ${new Date(nextAt).toLocaleString()}.` });
          return;
        }
        const r = await onVerify(id);
        setResult({ check: r });
      } else if (kind === "recheck") {
        const r = await onRecheck(id);
        setResult({ check: r });
      } else {
        const r = await onRelease(id);
        setResult({ released: r });
      }
    } catch (e) {
      setResult({ error: e?.message || String(e) });
    }
  };

  const check = result?.check;
  return (
    <section className="card" id="verify-card">
      <h2>2 · Verify a claim</h2>
      <p className="muted">
        Anyone may call <code>verify(claim_id)</code>: validators fetch{" "}
        <code>https://&lt;domain&gt;/.well-known/genlayer-proof.txt</code> themselves and must agree, byte for byte,
        on status, method, address, nonce and body hash. A VERIFIED claim is refreshed or revoked on re-verify;{" "}
        <code>recheck</code> is the explicit &ldquo;is this still true?&rdquo; for VERIFIED claims, and the claimant
        may <code>release</code> a claim at any time.
      </p>
      <form
        className="row"
        onSubmit={(ev) => {
          ev.preventDefault();
          run("verify");
        }}
      >
        <label>
          Claim ID
          <input type="number" min="1" value={claimId} onChange={(ev) => setClaimId(ev.target.value)} required />
        </label>
        <button type="submit" className="btn primary" disabled={busy}>
          Verify
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => run("recheck")} title="Only on VERIFIED claims">
          Recheck
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => run("release")} title="Only the claimant">
          Release
        </button>
      </form>
      {lastClaim?.last_checked_at ? (
        <p className="muted small">
          Last check on claim #{String(lastClaim.id)}: {String(lastClaim.last_status || "—")} (
          {String(lastClaim.last_reason || "—")}) at {String(lastClaim.last_checked_at)}
        </p>
      ) : null}
      {result?.error ? (
        <div className="status error">{result.error}</div>
      ) : check ? (
        <div className={`status ${check.status === "VERIFIED" ? "ok" : check.status === "UNREADABLE" ? "info" : "error"}`}>
          <p>
            <b>{check.status}</b> — {STATUS_TEXT[check.status] ?? ""}
            {check.reason ? (
              <>
                {" "}
                (reason: <code>{check.reason}</code>
                {check.http_status ? `, HTTP ${check.http_status}` : ""})
              </>
            ) : null}
          </p>
          <div className="kv">
            <span>Method</span>
            <code>{check.method || "—"}</code>
          </div>
          <div className="kv">
            <span>State</span>
            <code>
              {check.state_before} → {check.state_after}
            </code>
          </div>
          {check.fresh_until ? (
            <div className="kv">
              <span>Fresh until</span>
              <code>{check.fresh_until}</code>
            </div>
          ) : null}
          {check.superseded_claim ? (
            <div className="kv">
              <span>Superseded</span>
              <code>claim #{check.superseded_claim}</code>
            </div>
          ) : null}
        </div>
      ) : result?.released ? (
        <div className="status ok">
          Claim #{String(result.released.claim_id)} released — state is now <code>{result.released.state}</code>.
        </div>
      ) : null}
    </section>
  );
}
