import { useState } from "react";
import CopyButton from "./CopyButton.jsx";
import { EXAMPLES, checkDomainName as defaultCheckName, parseClaimReturn, validateDomain } from "../lib/proof.js";

// Claim a domain: claim(domain) returns the nonce and exactly what to publish
// (the proof file body, or the DNS TXT record). The contract validates the
// domain name itself; this form dry-runs check_domain_name first so a bad
// name fails fast with the contract's own message, before any wallet prompt.
export default function ClaimPanel({ onClaim, checkDomainName = defaultCheckName, readClient, contractAddress, busy }) {
  const [domain, setDomain] = useState("");
  const [result, setResult] = useState(null); // { claim, hash } | { error: string }
  const [checking, setChecking] = useState(false);

  const fillExample = (key) => {
    const ex = EXAMPLES[key];
    if (!ex) return;
    setDomain(ex.domain);
    setResult(null);
  };

  const submit = async (ev) => {
    ev.preventDefault();
    setResult(null);
    let d;
    try {
      d = validateDomain(domain);
    } catch (e) {
      setResult({ error: e?.message || String(e) });
      return;
    }
    setChecking(true);
    try {
      // Dry-run the contract's own normalization rules before spending a write.
      const check = await checkDomainName(readClient, contractAddress, d);
      if (!check?.ok) {
        setResult({ error: check?.error || "The contract rejected this domain name." });
        return;
      }
      const r = await onClaim(d);
      const claim = parseClaimReturn(r?.returnValue);
      setResult(claim ? { claim, hash: r?.hash } : { claim: null, hash: r?.hash, raw: r?.returnValue });
    } catch (e) {
      setResult({ error: e?.message || String(e) });
    } finally {
      setChecking(false);
    }
  };

  return (
    <section className="card" id="claim-card">
      <h2>1 · Claim a domain</h2>
      <p className="muted">
        Open a claim for a domain you control. You get a nonce and the exact proof text to publish at{" "}
        <code>https://&lt;domain&gt;/.well-known/genlayer-proof.txt</code> (or as a DNS TXT record on{" "}
        <code>_genlayer.&lt;domain&gt;</code>). At most one new claim per minute per address, 20 open claims per
        address, 10 pending per domain.
      </p>
      <form onSubmit={submit}>
        <label>
          Domain (bare name, no scheme — e.g. example.org)
          <input
            type="text"
            placeholder="example.org"
            value={domain}
            onChange={(ev) => setDomain(ev.target.value)}
            required
          />
        </label>
        <div className="row">
          <span className="muted small">Fill an example:</span>
          {Object.entries(EXAMPLES).map(([key, ex]) => (
            <button key={key} type="button" className="btn small" onClick={() => fillExample(key)} title={ex.note}>
              {ex.domain}
            </button>
          ))}
        </div>
        <button type="submit" className="btn primary" disabled={busy || checking}>
          {checking ? "Checking name…" : "Claim domain"}
        </button>
      </form>
      {result?.error ? (
        <div className="status error">{result.error}</div>
      ) : result?.claim ? (
        <div className="status ok">
          <p>
            <b>Claim #{String(result.claim.claim_id)}</b> for <code>{result.claim.domain}</code> — nonce expires{" "}
            {String(result.claim.nonce_expires_at)}
          </p>
          <div className="kv">
            <span>Nonce</span>
            <code>{result.claim.nonce}</code>
            <CopyButton text={result.claim.nonce} />
          </div>
          <div className="kv">
            <span>Proof file</span>
            <a href={result.claim.file_url} target="_blank" rel="noopener noreferrer">
              {result.claim.file_url}
            </a>
          </div>
          <p className="muted small">Publish exactly this text at the proof URL (plain text, HTTP 200):</p>
          <pre className="proof">{result.claim.file_body}</pre>
          <CopyButton text={result.claim.file_body} label="Copy proof text" />
          {result.claim.dns_txt ? (
            <>
              <p className="muted small">Or, if serving a file is not possible, this DNS TXT record:</p>
              <div className="kv">
                <span>Name</span>
                <code>{result.claim.dns_name}</code>
                <CopyButton text={result.claim.dns_name} />
              </div>
              <div className="kv">
                <span>Value</span>
                <code>{result.claim.dns_txt}</code>
                <CopyButton text={result.claim.dns_txt} />
              </div>
            </>
          ) : null}
          <p className="muted small">
            Then run step 2 (Verify) with claim #{String(result.claim.claim_id)} — only after the file is live.
          </p>
        </div>
      ) : result ? (
        <div className="status info">
          Claim submitted (tx <code>{String(result.hash ?? "")}</code>). The return value could not be parsed — look
          the claim up in step 3 by domain or address.
          {result.raw ? (
            <>
              <br />
              Returned: <code>{String(result.raw)}</code>
            </>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
