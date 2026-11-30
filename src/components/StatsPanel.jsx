// Registry stats (get_stats) and the deployment config (get_config).
export default function StatsPanel({ stats, config, error }) {
  return (
    <section className="card" id="stats-card">
      <h2>Registry stats</h2>
      {error ? (
        <p className="status error">Could not load stats: {error}</p>
      ) : stats ? (
        <>
          <div className="stats">
            <div className="stat">
              <b>{String(stats.claims)}</b>
              <span>claims</span>
            </div>
            <div className="stat">
              <b>{String(stats.checks)}</b>
              <span>checks</span>
            </div>
            <div className="stat">
              <b>{String(stats.owned_domains)}</b>
              <span>owned domains</span>
            </div>
            <div className="stat">
              <b>{String(stats.checks_verified)}</b>
              <span>verified checks</span>
            </div>
            <div className="stat">
              <b>{String(stats.checks_not_found)}</b>
              <span>not found</span>
            </div>
            <div className="stat">
              <b>{String(stats.checks_mismatch)}</b>
              <span>mismatch</span>
            </div>
            <div className="stat">
              <b>{String(stats.revocations)}</b>
              <span>revocations</span>
            </div>
            <div className="stat">
              <b>{String(stats.transfers)}</b>
              <span>transfers</span>
            </div>
            <div className="stat">
              <b>{String(stats.releases)}</b>
              <span>releases</span>
            </div>
          </div>
          {config ? (
            <div className="muted small">
              Config — chain {String(config.chain_id)} · proof fresh for {String(config.proof_ttl_hours)}h · claim
              nonce valid {String(config.claim_ttl_hours)}h · DNS fallback{" "}
              {config.dns_fallback ? "on" : "off"} · one check per {Number(config.min_check_interval_s) / 60} min
              per claim · one new claim per {String(config.min_claim_interval_s)}s per address · max{" "}
              {String(config.max_open_per_address)} open claims per address · max{" "}
              {String(config.max_pending_per_domain)} pending per domain
            </div>
          ) : null}
        </>
      ) : (
        <p className="muted">Loading…</p>
      )}
    </section>
  );
}
