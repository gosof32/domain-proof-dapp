import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { APP_REPO, CONTRACT_ADDRESS, CONTRACT_REPO, EXPLORER_BASE, RPC_URL } from "./config.js";
import {
  connectWallet as defaultConnect,
  createReadClient,
  writeAndFinalize as defaultWrite,
} from "./lib/wallet.js";
import {
  checkDomainName as defaultCheckDomainName,
  claimsOf as defaultClaimsOf,
  domainsOf as defaultDomainsOf,
  readClaimHistory as defaultGetClaimHistory,
  isVerified as defaultIsVerified,
  listClaims as defaultListClaims,
  ownerOf as defaultOwnerOf,
  parseClaimReturn,
  readClaim as defaultReadClaim,
  readConfig as defaultReadConfig,
  readDomain as defaultReadDomain,
  readStats as defaultReadStats,
  shortAddr,
} from "./lib/proof.js";
import StatsPanel from "./components/StatsPanel.jsx";
import ClaimPanel from "./components/ClaimPanel.jsx";
import VerifyPanel from "./components/VerifyPanel.jsx";
import LookupPanel from "./components/LookupPanel.jsx";
import TxLog from "./components/TxLog.jsx";
import CopyButton from "./components/CopyButton.jsx";

const errText = (e) => e?.shortMessage ?? e?.message ?? String(e);

export default function App({
  contractAddress = CONTRACT_ADDRESS,
  connect = defaultConnect,
  writeTx = defaultWrite,
  readStats = defaultReadStats,
  readConfig = defaultReadConfig,
  readClaim = defaultReadClaim,
  checkDomainName = defaultCheckDomainName,
  isVerified = defaultIsVerified,
  ownerOf = defaultOwnerOf,
  domainsOf = defaultDomainsOf,
  claimsOf = defaultClaimsOf,
  getClaimHistory = defaultGetClaimHistory,
  readDomain = defaultReadDomain,
  listClaims = defaultListClaims,
  readClient: injectedReadClient,
}) {
  const readClient = useMemo(() => injectedReadClient ?? createReadClient(), [injectedReadClient]);
  const [wallet, setWallet] = useState(null);
  const [walletError, setWalletError] = useState("");
  const [sdkReady, setSdkReady] = useState(false);
  const [sdkError, setSdkError] = useState("");
  const [stats, setStats] = useState(null);
  const [config, setConfig] = useState(null);
  const [statsError, setStatsError] = useState("");
  const [txs, setTxs] = useState([]);
  const [busy, setBusy] = useState(false);
  const txId = useRef(0);

  // Follow account switches in the wallet; drop the session on disconnect.
  useEffect(() => {
    const p = wallet?.provider;
    if (!p?.on) return undefined;
    const onAccounts = (accs) => {
      if (!Array.isArray(accs) || accs.length === 0) setWallet(null);
      else if (accs[0].toLowerCase() !== wallet.address.toLowerCase()) {
        connect().then(setWallet).catch(() => setWallet(null));
      }
    };
    p.on("accountsChanged", onAccounts);
    return () => p.removeListener?.("accountsChanged", onAccounts);
  }, [wallet, connect]);

  const loadStats = useCallback(async () => {
    try {
      const [s, c] = await Promise.all([readStats(readClient, contractAddress), readConfig(readClient, contractAddress)]);
      setStats(s);
      setConfig(c);
      setStatsError("");
    } catch (e) {
      setStatsError(errText(e));
    }
  }, [readClient, contractAddress, readStats, readConfig]);

  // Boot: SDK read client, then stats + config.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // Touch the client once so a broken SDK surfaces here, not on first read.
        await readStats(readClient, contractAddress);
        if (cancelled) return;
        setSdkReady(true);
        await loadStats();
      } catch (e) {
        if (!cancelled) setSdkError(errText(e));
      }
    })();
    return () => {
      cancelled = true;
    };
    // Run once on mount (readStats/loadStats are stable callbacks).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleConnect = async () => {
    setWalletError("");
    try {
      const w = await connect();
      setWallet(w);
    } catch (e) {
      setWalletError(errText(e));
    }
  };

  // Submit a write and track it through consensus. Returns the described
  // receipt ({ hash, status, consensus, execution, ok, returnValue }).
  const submitWrite = async (functionName, args, label) => {
    if (!wallet?.client) throw new Error("Connect your wallet first (MetaMask on Studionet).");
    const id = ++txId.current;
    setTxs((prev) => [{ id, label, phase: "signing" }, ...prev]);
    const update = (patch) => setTxs((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)));
    try {
      const { hash, result } = await writeTx({
        walletClient: wallet.client,
        readClient,
        address: contractAddress,
        account: wallet.address,
        functionName,
        args,
        onUpdate: (u) => {
          if (u.phase === "fee-retry") update({ phase: "fee-retry" });
          else if (u.phase === "pending") update({ phase: "pending", hash: u.hash });
          else if (u.phase === "poll") update({ phase: "poll", hash: u.hash, receipt: u.receipt });
          else if (u.phase === "finalized") update({ phase: "finalized", hash: u.hash, receipt: u.result, kind: u.result.ok ? "ok" : "error" });
        },
      });
      return { hash, ...result };
    } catch (e) {
      update({ phase: "error", error: errText(e), kind: "error" });
      throw e;
    }
  };

  // A check write (verify/recheck) returns a check-entry dict; parse it out
  // of the receipt's return value so the panel can render it.
  const parseCheck = (r, verb) => {
    const check = parseClaimReturn(r?.returnValue);
    if (!check || typeof check.status !== "string") {
      throw new Error(`${verb} finalized, but the check result could not be parsed: ${String(r?.returnValue ?? "")}`);
    }
    return check;
  };

  const doClaim = async (domain) => {
    setBusy(true);
    try {
      const r = await submitWrite("claim", [domain], `claim("${domain}")`);
      if (r.status === "FINALIZED" && r.ok) await loadStats();
      return r;
    } finally {
      setBusy(false);
    }
  };

  const doVerify = async (id) => {
    setBusy(true);
    try {
      const r = await submitWrite("verify", [id], `verify(#${id})`);
      const check = parseCheck(r, "Verify");
      if (r.status === "FINALIZED" && r.ok) await loadStats();
      return check;
    } finally {
      setBusy(false);
    }
  };

  const doRecheck = async (id) => {
    setBusy(true);
    try {
      const r = await submitWrite("recheck", [id], `recheck(#${id})`);
      const check = parseCheck(r, "Recheck");
      if (r.status === "FINALIZED" && r.ok) await loadStats();
      return check;
    } finally {
      setBusy(false);
    }
  };

  const doRelease = async (id) => {
    setBusy(true);
    try {
      const r = await submitWrite("release", [id], `release(#${id})`);
      const out = parseClaimReturn(r?.returnValue);
      if (!out || typeof out.state !== "string") {
        throw new Error(`Release finalized, but the result could not be parsed: ${String(r?.returnValue ?? "")}`);
      }
      if (r.status === "FINALIZED" && r.ok) await loadStats();
      return out;
    } finally {
      setBusy(false);
    }
  };

  const doLoadClaim = (id) => readClaim(readClient, contractAddress, id);

  const lookups = useMemo(
    () => ({
      isVerified: (domain, addr, hours) => isVerified(readClient, contractAddress, domain, addr, hours),
      ownerOf: (domain) => ownerOf(readClient, contractAddress, domain),
      domainsOf: (addr) => domainsOf(readClient, contractAddress, addr),
      claimsOf: (addr) => claimsOf(readClient, contractAddress, addr),
      getClaim: (id) => readClaim(readClient, contractAddress, id),
      getDomain: (domain) => readDomain(readClient, contractAddress, domain),
      getClaimHistory: (id) => getClaimHistory(readClient, contractAddress, id),
      listClaims: (offset, limit) => listClaims(readClient, contractAddress, offset, limit),
    }),
    [readClient, contractAddress, isVerified, ownerOf, domainsOf, claimsOf, readClaim, readDomain, getClaimHistory, listClaims],
  );

  return (
    <>
      <header className="topbar">
        <div className="brand">
          <h1>Domain Proof</h1>
          <p className="tagline">Prove a wallet owns a domain — settled by GenLayer validator consensus</p>
        </div>
        <div className="net">
          <span className="pill" title="Network">
            Studionet &middot; chain 61999 (testnet)
          </span>
          {wallet ? (
            <>
              <span className="account">{shortAddr(wallet.address)}</span>
              <button className="btn" disabled type="button">
                Connected
              </button>
            </>
          ) : (
            <button className="btn primary" onClick={handleConnect} type="button">
              Connect wallet
            </button>
          )}
        </div>
        {walletError ? <p className="status error">Wallet connection failed: {walletError}</p> : null}
      </header>

      <main>
        <section className="card" id="contract-card">
          <h2>Contract</h2>
          <div className="kv">
            <span>Address</span>
            <code>{contractAddress}</code>
            <a href={`${EXPLORER_BASE}/address/${contractAddress}`} target="_blank" rel="noopener noreferrer">
              Explorer &#8599;
            </a>
            <CopyButton text={contractAddress} />
          </div>
          <div className="kv">
            <span>Source</span>
            <a href={CONTRACT_REPO} target="_blank" rel="noopener noreferrer">
              {CONTRACT_REPO.replace("https://", "")}
            </a>
          </div>
          <div className="kv">
            <span>RPC</span>
            <code>{RPC_URL}</code>
          </div>
          <p className="muted">
            Testnet only. Reads work without a wallet. Writes need MetaMask connected to Studionet and test GEN. How
            it works: <code>claim(domain)</code> gives you a nonce — publish it at{" "}
            <code>https://&lt;domain&gt;/.well-known/genlayer-proof.txt</code> (or as a DNS TXT record), then{" "}
            <code>verify(claim_id)</code>. Validators fetch the file themselves and agree only on identical status,
            method, address, nonce and body hash. No LLM, no money moves.
          </p>
          {sdkError ? (
            <div className="status error">Could not load the GenLayer SDK: {sdkError}. Check your connection and reload.</div>
          ) : (
            <div className="status ok">{sdkReady ? "SDK ready — connected to Studionet RPC (reads need no wallet)." : "Loading GenLayer SDK…"}</div>
          )}
        </section>

        <StatsPanel stats={stats} config={config} error={statsError} />

        <ClaimPanel
          onClaim={doClaim}
          checkDomainName={checkDomainName}
          readClient={readClient}
          contractAddress={contractAddress}
          busy={busy}
        />
        <VerifyPanel
          onVerify={doVerify}
          onRecheck={doRecheck}
          onRelease={doRelease}
          onLoadClaim={doLoadClaim}
          busy={busy}
        />
        <LookupPanel lookups={lookups} busy={busy} />
        <TxLog txs={txs} />
      </main>

      <footer>
        <p className="muted small">
          Domain Proof dApp &middot; Vite + React &middot; SDK <code>genlayer-js@1.1.8</code> &middot; contract{" "}
          <code>{contractAddress}</code> on Studionet (chain 61999) &middot; testnet only, no mainnet. &middot;{" "}
          <a href={APP_REPO} target="_blank" rel="noopener noreferrer">
            Source
          </a>
        </p>
      </footer>
    </>
  );
}
