# v0.2.16
# { "Depends": "py-genlayer:1jb45aa8ynh2a9c9xn3b7qqh8sm5q93hwfp7jqmwsfhh8jpz09h6" }
"""
Domain Proof: binds a wallet address to a web domain through GenLayer consensus.

Flow
----
1. claim(domain): the caller (the claimant) gets a claim id and a nonce that is unique to
   this contract, this claim, this domain and this address.
2. The claimant publishes, on the domain itself,

       https://<domain>/.well-known/genlayer-proof.txt

       address=0x<claimant address>
       nonce=<nonce>
       chain=<chain id>          (optional; must equal the contract's chain id if present)
       domain=<domain>           (optional; must equal the claimed domain if present)

   or, if serving a file is not possible, a DNS TXT record on _genlayer.<domain>:

       genlayer-proof address=0x<claimant address> nonce=<nonce>

3. verify(claim_id): every validator fetches the file itself (gl.nondet.web.get). Only if the
   file is NOT_FOUND does it fall back to DNS-over-HTTPS (dns.google JSON API). Contract code
   parses the body deterministically. No model is involved anywhere.

How consensus is used
---------------------
* Leader and validators each produce a check result. The consensus-relevant part is the
  canonical tuple (status, method, address, nonce, body_sha256):
    - status      VERIFIED | MISMATCH | NOT_FOUND | UNREADABLE
    - method      "file" | "dns" | ""
    - address     the address the proof names (lowercase hex), "" if none
    - nonce       the nonce the proof names, "" if none
    - body_sha256 sha256 of the normalized proof (BOM stripped, CRLF -> LF, lines trimmed,
                  blank and comment lines dropped); "" for NOT_FOUND / UNREADABLE so that
                  volatile error pages never block agreement.
* Validator (gl.vm.run_nondet_unsafe): re-runs the check and votes yes only if the leader's
  result is well formed and its canonical tuple is strictly equal to its own. A leader that
  forges VERIFIED, changes the address or hash, or reports a different status is rejected.
* After consensus, state changes are deterministic:
    PENDING  + VERIFIED                 -> VERIFIED, domain owner = this claim (an older owner
                                           claim is SUPERSEDED: the newer proof wins)
    VERIFIED + VERIFIED                 -> refreshed (last_verified_at = now)
    VERIFIED + NOT_FOUND / MISMATCH     -> REVOKED, domain released
    anything + UNREADABLE               -> recorded only (a server outage never revokes)

A verification is fresh for proof_ttl_hours (constructor). Consumers call
is_verified(domain, address, max_age_hours) or owner_of(domain). No money moves.
"""
import json
import re
import hashlib
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from genlayer import *


# ---------------------------------------------------------------- constants

ST_VERIFIED = "VERIFIED"
ST_MISMATCH = "MISMATCH"
ST_NOT_FOUND = "NOT_FOUND"
ST_UNREADABLE = "UNREADABLE"
CHECK_STATUSES = (ST_VERIFIED, ST_MISMATCH, ST_NOT_FOUND, ST_UNREADABLE)

CL_PENDING = "PENDING"
CL_VERIFIED = "VERIFIED"
CL_REVOKED = "REVOKED"
CL_SUPERSEDED = "SUPERSEDED"
CL_RELEASED = "RELEASED"
CLAIM_STATES = (CL_PENDING, CL_VERIFIED, CL_REVOKED, CL_SUPERSEDED, CL_RELEASED)
FINAL_STATES = (CL_REVOKED, CL_SUPERSEDED, CL_RELEASED)

M_FILE = "file"
M_DNS = "dns"
METHODS = (M_FILE, M_DNS, "")

# Diagnostic reason codes (not part of the consensus tuple, but must be one of these).
REASONS = (
    "ok", "address_mismatch", "nonce_mismatch", "chain_mismatch", "domain_mismatch",
    "http_404", "http_410", "html", "no_proof_fields", "dns_nxdomain", "dns_no_record",
    "http_error", "fetch_failed", "too_large", "not_utf8", "binary", "ambiguous",
    "bad_address", "bad_nonce", "bad_chain", "incomplete", "dns_error", "dns_bad_json",
)

WELL_KNOWN_PATH = "/.well-known/genlayer-proof.txt"
DNS_PREFIX = "_genlayer."
DNS_RECORD_TAG = "genlayer-proof"
DOH_URL = "https://dns.google/resolve?name={name}&type=TXT"

MAX_BODY_BYTES = 16_384
MAX_DOMAIN_LEN = 253
NONCE_HEX_LEN = 32
PROOF_TTL_LIMIT = (1, 24 * 366)
CLAIM_TTL_LIMIT = (1, 24 * 30)
CHAIN_ID_LIMIT = (1, 2 ** 53)
MIN_CHECK_INTERVAL_S = 300  # per claim: one verify/recheck per 5 minutes
MIN_CLAIM_INTERVAL_S = 60  # per address: one new claim per minute
MAX_OPEN_PER_ADDRESS = 20  # pending + verified claims held by one address
MAX_PENDING_PER_DOMAIN = 10
MAX_CLAIMS = 100_000
CLAIM_HISTORY_LIMIT = 20
DOMAIN_HISTORY_LIMIT = 30

LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")
TLD_RE = re.compile(r"^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$")
ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")
NONCE_RE = re.compile(r"^[0-9a-f]{32}$")
CHAIN_RE = re.compile(r"^[0-9]{1,16}$")
LINE_RE = re.compile(r"^([A-Za-z][A-Za-z0-9_-]{0,31})\s*=\s*(.*)$")
HTML_RE = re.compile(r"<\s*(!doctype|html|head|body|script|meta|div|title)\b", re.I)
PROOF_KEYS = ("address", "nonce", "chain", "domain")
# Special-use / non-public names (RFC 6761, RFC 6762, RFC 7686, RFC 8375) and common LAN suffixes.
RESERVED_SUFFIXES = ("localhost", "local", "internal", "intranet", "lan", "home", "corp", "test", "example",
                     "invalid", "onion", "arpa", "localdomain", "home.arpa")
RESULT_KEYS = ("status", "method", "address", "nonce", "body_sha256", "reason", "http_status")


# ---------------------------------------------------------------- storage


@allow_storage
@dataclass
class Claim:
    domain: str
    claimant: Address
    nonce: str
    state: str
    created_at: str
    nonce_expires_at: str
    check_count: u256
    last_checked_at: str
    last_status: str
    last_reason: str
    last_method: str
    last_body_sha256: str
    first_verified_at: str
    last_verified_at: str
    ended_at: str
    ended_reason: str


# ---------------------------------------------------------------- pure helpers: time


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(ts: datetime) -> str:
    return ts.astimezone(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _from_iso(value: str) -> datetime:
    ts = datetime.fromisoformat(str(value).strip().replace("Z", "+00:00"))
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=timezone.utc)
    return ts.astimezone(timezone.utc)


# ---------------------------------------------------------------- pure helpers: domains


def _punycode_ok(label: str) -> bool:
    """An xn-- label must decode to a non-ASCII Unicode label (IDNA A-label sanity check)."""
    body = label[4:]
    if not body:
        return False
    try:
        decoded = body.encode("ascii").decode("punycode")
    except Exception:
        return False
    if not decoded or decoded.isascii():
        return False
    for ch in decoded:
        if not ch.isprintable() or ch.isspace() or ch in "./:@":
            return False
    try:
        return decoded.encode("punycode").decode("ascii") == body
    except Exception:
        return False


def _domain_error(raw) -> str:
    """'' if raw is an acceptable public domain name (after _normalize_domain), else a message."""
    s = str(raw if raw is not None else "")
    if not s:
        return "domain is empty"
    if len(s) > MAX_DOMAIN_LEN:
        return "domain is too long"
    if not s.isascii():
        return "domain must be ASCII; write internationalized names in punycode (xn--...)"
    if "://" in s:
        return "give a bare domain, not a URL (no scheme)"
    for ch, what in (("[", "IPv6 literal"), ("/", "path"), ("?", "query"), ("#", "fragment"), ("@", "user info"),
                     (":", "port"), ("\\", "backslash"), ("*", "wildcard"), ("_", "underscore")):
        if ch in s:
            return f"domain must not contain a {what} ('{ch}')"
    if any(c.isspace() for c in s):
        return "domain must not contain whitespace"
    labels = s.split(".")
    if len(labels) < 2:
        return "domain needs at least two labels (e.g. example.com)"
    for lab in labels:
        if not lab:
            return "domain has an empty label"
        if LABEL_RE.match(lab) is None:
            return "invalid domain label: " + lab[:63]
        if lab[2:4] == "--" and not lab.startswith("xn--"):
            return "label uses the reserved '--' form: " + lab[:63]
        if lab.startswith("xn--") and not _punycode_ok(lab):
            return "invalid punycode label: " + lab[:63]
    if all(lab.isdigit() for lab in labels):
        return "IP addresses are not domains"
    if TLD_RE.match(labels[-1]) is None:
        return "top-level label must be letters or punycode"
    for suf in RESERVED_SUFFIXES:
        if s == suf or s.endswith("." + suf):
            return "special-use / non-public domain: ." + suf
    return ""


def _normalize_domain(raw) -> str:
    """Lowercase, trim, drop one trailing root dot. Validation is separate (_domain_error)."""
    s = str(raw if raw is not None else "").strip().lower()
    if s.endswith(".") and not s.endswith(".."):
        s = s[:-1]
    return s


def _check_domain(raw) -> str:
    d = _normalize_domain(raw)
    err = _domain_error(d)
    if err:
        raise gl.vm.UserError("[INVALID] " + err)
    return d


def _proof_url(domain: str) -> str:
    return "https://" + domain + WELL_KNOWN_PATH


def _doh_url(domain: str) -> str:
    return DOH_URL.format(name=DNS_PREFIX + domain)


def _make_nonce(contract_hex: str, claim_id: int, domain: str, claimant_hex: str, now_iso: str) -> str:
    seed = f"genlayer-domain-proof|{contract_hex.lower()}|{claim_id}|{domain}|{claimant_hex.lower()}|{now_iso}"
    return hashlib.sha256(seed.encode()).hexdigest()[:NONCE_HEX_LEN]


def _expected_file(claimant_hex: str, nonce: str, chain_id: int, domain: str) -> str:
    return f"address={claimant_hex.lower()}\nnonce={nonce}\nchain={chain_id}\ndomain={domain}\n"


def _expected_txt(claimant_hex: str, nonce: str) -> str:
    return f"{DNS_RECORD_TAG} address={claimant_hex.lower()} nonce={nonce}"


# ---------------------------------------------------------------- pure helpers: parsing


def _result(status: str, method: str = "", address: str = "", nonce: str = "", body_sha256: str = "",
            reason: str = "", http_status: int = 0) -> dict:
    return {"status": status, "method": method, "address": address, "nonce": nonce, "body_sha256": body_sha256,
            "reason": reason, "http_status": int(http_status)}


def _decode(body: bytes):
    """Bytes -> (text | None, reason). Strict UTF-8, one leading BOM removed, no NUL bytes."""
    if body is None:
        return None, "fetch_failed"
    if len(body) > MAX_BODY_BYTES:
        return None, "too_large"
    try:
        text = bytes(body).decode("utf-8")
    except Exception:
        return None, "not_utf8"
    if text.startswith("\ufeff"):
        text = text[1:]
    if "\x00" in text:
        return None, "binary"
    return text, ""


def _looks_html(text: str) -> bool:
    head = text.lstrip()[:2048]
    return head.startswith("<") or HTML_RE.search(head) is not None


def _normalize_body(text: str) -> str:
    """Canonical form that is hashed: LF line ends, each line trimmed, blank and # lines dropped."""
    if text.startswith("\ufeff"):
        text = text[1:]
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    kept = []
    for ln in lines:
        t = ln.strip()
        if t and not t.startswith("#"):
            kept.append(t)
    return "\n".join(kept)


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _collect(pairs: list):
    """[(key, value)] -> ({key: value}, reason). Unknown keys are ignored; a known key that appears
    with two different values makes the proof ambiguous (e.g. an injected second address)."""
    fields = {}
    for k, v in pairs:
        k = k.lower()
        if k not in PROOF_KEYS:
            continue
        v = v.strip()
        if k == "address":
            v = v.lower()
        if k in fields and fields[k] != v:
            return None, "ambiguous"
        fields[k] = v
    return fields, ""


def _judge(fields: dict, method: str, digest: str, claimant_hex: str, nonce: str, chain_id: int,
           domain: str) -> dict:
    """Proof fields -> check result. Pure and deterministic."""
    if "address" not in fields and "nonce" not in fields:
        return _result(ST_NOT_FOUND, reason="no_proof_fields")
    if "address" not in fields or "nonce" not in fields:
        return _result(ST_UNREADABLE, reason="incomplete")
    addr, got_nonce = fields["address"], fields["nonce"]
    if ADDRESS_RE.match(addr) is None:
        return _result(ST_UNREADABLE, reason="bad_address")
    if NONCE_RE.match(got_nonce.lower()) is None:
        return _result(ST_UNREADABLE, reason="bad_nonce")
    got_nonce = got_nonce.lower()
    if "chain" in fields and CHAIN_RE.match(fields["chain"]) is None:
        return _result(ST_UNREADABLE, reason="bad_chain")
    reason = "ok"
    if addr != claimant_hex.lower():
        reason = "address_mismatch"
    elif got_nonce != nonce:
        reason = "nonce_mismatch"
    elif "chain" in fields and int(fields["chain"]) != int(chain_id):
        reason = "chain_mismatch"
    elif "domain" in fields and _normalize_domain(fields["domain"]) != domain:
        reason = "domain_mismatch"
    status = ST_VERIFIED if reason == "ok" else ST_MISMATCH
    return _result(status, method, addr, got_nonce, digest, reason)


def _parse_file(text: str, claimant_hex: str, nonce: str, chain_id: int, domain: str) -> dict:
    if _looks_html(text):
        return _result(ST_NOT_FOUND, reason="html")
    norm = _normalize_body(text)
    pairs = []
    for ln in norm.split("\n"):
        m = LINE_RE.match(ln)
        if m is not None:
            pairs.append((m.group(1), m.group(2)))
    fields, err = _collect(pairs)
    if fields is None:
        return _result(ST_UNREADABLE, reason=err)
    return _judge(fields, M_FILE, _sha(norm), claimant_hex, nonce, chain_id, domain)


def _txt_value(data) -> str:
    """dns.google returns TXT data unquoted and joined; tolerate the quoted multi-string form too."""
    s = str(data or "").strip()
    if s.startswith('"') and s.endswith('"') and len(s) >= 2:
        parts = re.findall(r'"((?:[^"\\]|\\.)*)"', s)
        if parts:
            s = "".join(parts)
    return s.replace('\\"', '"').strip()


def _parse_doh(text: str, claimant_hex: str, nonce: str, chain_id: int, domain: str) -> dict:
    try:
        doc = json.loads(text)
    except Exception:
        return _result(ST_UNREADABLE, reason="dns_bad_json")
    if not isinstance(doc, dict) or not isinstance(doc.get("Status"), int):
        return _result(ST_UNREADABLE, reason="dns_bad_json")
    if doc["Status"] == 3:
        return _result(ST_NOT_FOUND, reason="dns_nxdomain")
    if doc["Status"] != 0:
        return _result(ST_UNREADABLE, reason="dns_error")
    want = (DNS_PREFIX + domain + ".").lower()
    records = []
    answers = doc.get("Answer") or []
    if not isinstance(answers, list):
        return _result(ST_UNREADABLE, reason="dns_bad_json")
    for a in answers:
        if not isinstance(a, dict) or a.get("type") != 16:
            continue
        if str(a.get("name", "")).lower() not in (want, want[:-1]):
            continue
        val = " ".join(_txt_value(a.get("data")).split())
        toks = val.split(" ")
        if toks and toks[0].lower() == DNS_RECORD_TAG:
            records.append(val)
    if not records:
        return _result(ST_NOT_FOUND, reason="dns_no_record")
    records = sorted(set(records))
    pairs = []
    for rec in records:
        for tok in rec.replace(";", " ").split(" ")[1:]:
            if "=" in tok:
                k, v = tok.split("=", 1)
                pairs.append((k, v))
    fields, err = _collect(pairs)
    if fields is None:
        return _result(ST_UNREADABLE, reason=err)
    return _judge(fields, M_DNS, _sha("\n".join(records)), claimant_hex, nonce, chain_id, domain)


def _well_formed(r) -> bool:
    if not isinstance(r, dict):
        return False
    for k in RESULT_KEYS:
        if k not in r:
            return False
    if r["status"] not in CHECK_STATUSES or r["method"] not in METHODS or r["reason"] not in REASONS:
        return False
    for k in ("address", "nonce", "body_sha256"):
        if not isinstance(r[k], str):
            return False
    if not isinstance(r["http_status"], int) or isinstance(r["http_status"], bool):
        return False
    if r["status"] in (ST_VERIFIED, ST_MISMATCH):
        return (ADDRESS_RE.match(r["address"]) is not None and NONCE_RE.match(r["nonce"]) is not None
                and re.fullmatch(r"[0-9a-f]{64}", r["body_sha256"]) is not None and r["method"] in (M_FILE, M_DNS))
    return r["address"] == "" and r["nonce"] == "" and r["body_sha256"] == "" and r["method"] == ""


def _canonical(r: dict) -> tuple:
    return (r["status"], r["method"], r["address"], r["nonce"], r["body_sha256"])


def _agree(theirs, mine: dict) -> bool:
    """Validator rule: strict equality on the canonical tuple of a well-formed result."""
    return _well_formed(theirs) and _canonical(theirs) == _canonical(mine)


# ---------------------------------------------------------------- non-deterministic read


def _get(url: str, accept: str):
    """(http_status, body bytes | None). Network errors -> (0, None)."""
    try:
        resp = gl.nondet.web.get(url, headers={"User-Agent": "genlayer-domain-proof/0.1", "Accept": accept})
    except Exception:
        return 0, None
    status = getattr(resp, "status", None) or getattr(resp, "status_code", 0) or 0
    return int(status), resp.body


def _check_file(domain: str, claimant_hex: str, nonce: str, chain_id: int) -> dict:
    status, body = _get(_proof_url(domain), "text/plain")
    if status in (404, 410):
        return _result(ST_NOT_FOUND, reason=f"http_{status}", http_status=status)
    if status == 0:
        return _result(ST_UNREADABLE, reason="fetch_failed")
    if status != 200:
        return _result(ST_UNREADABLE, reason="http_error", http_status=status)
    text, err = _decode(body)
    if text is None:
        return _result(ST_UNREADABLE, reason=err, http_status=status)
    r = _parse_file(text, claimant_hex, nonce, chain_id, domain)
    r["http_status"] = status
    return r


def _check_dns(domain: str, claimant_hex: str, nonce: str, chain_id: int) -> dict:
    status, body = _get(_doh_url(domain), "application/dns-json")
    if status == 0:
        return _result(ST_UNREADABLE, reason="fetch_failed")
    if status != 200:
        return _result(ST_UNREADABLE, reason="dns_error", http_status=status)
    text, err = _decode(body)
    if text is None:
        return _result(ST_UNREADABLE, reason=err, http_status=status)
    r = _parse_doh(text, claimant_hex, nonce, chain_id, domain)
    r["http_status"] = status
    return r


def _check(domain: str, claimant_hex: str, nonce: str, chain_id: int, dns_fallback: bool) -> dict:
    """The file is authoritative; DNS TXT is consulted only when the file is NOT_FOUND."""
    r = _check_file(domain, claimant_hex, nonce, chain_id)
    if r["status"] != ST_NOT_FOUND or not dns_fallback:
        return r
    d = _check_dns(domain, claimant_hex, nonce, chain_id)
    if d["status"] == ST_NOT_FOUND:
        return r
    return d


# ---------------------------------------------------------------- contract


class DomainProof(gl.Contract):
    chain_id: u256
    proof_ttl_hours: u256
    claim_ttl_hours: u256
    dns_fallback: bool
    claim_count: u256
    claims: TreeMap[str, Claim]
    claim_history: TreeMap[str, str]  # claim id -> JSON list of checks, newest last, bounded
    domain_owner: TreeMap[str, str]  # domain -> claim id of the active VERIFIED claim
    domain_claims: TreeMap[str, str]  # domain -> JSON list of claim ids (pending + active)
    domain_history: TreeMap[str, str]  # domain -> JSON list of events, bounded
    address_claims: TreeMap[str, str]  # lowercase address -> JSON list of open claim ids
    last_claim_at: TreeMap[str, str]  # lowercase address -> iso time of its last claim
    stats: TreeMap[str, u256]

    def __init__(self, chain_id: int, proof_ttl_hours: int, claim_ttl_hours: int, dns_fallback: bool):
        for name, v, (lo, hi) in (("chain_id", chain_id, CHAIN_ID_LIMIT),
                                  ("proof_ttl_hours", proof_ttl_hours, PROOF_TTL_LIMIT),
                                  ("claim_ttl_hours", claim_ttl_hours, CLAIM_TTL_LIMIT)):
            if not (lo <= int(v) <= hi):
                raise gl.vm.UserError(f"[INVALID] {name} must be {lo}-{hi}")
        self.chain_id = u256(int(chain_id))
        self.proof_ttl_hours = u256(int(proof_ttl_hours))
        self.claim_ttl_hours = u256(int(claim_ttl_hours))
        self.dns_fallback = bool(dns_fallback)
        self.claim_count = u256(0)

    # ----- internals

    def _bump(self, key: str, n: int = 1) -> None:
        self.stats[key] = u256(int(self.stats.get(key, u256(0))) + n)

    def _claim(self, claim_id: int) -> Claim:
        c = self.claims.get(str(claim_id))
        if c is None:
            raise gl.vm.UserError("[NOT_FOUND] unknown claim")
        return c

    def _ids(self, table: TreeMap[str, str], key: str) -> list:
        return json.loads(table.get(key, "[]"))

    def _set_ids(self, table: TreeMap[str, str], key: str, ids: list) -> None:
        table[key] = json.dumps(ids)

    def _drop_open(self, claim_id: int, c: Claim) -> None:
        a = c.claimant.as_hex.lower()
        self._set_ids(self.address_claims, a, [i for i in self._ids(self.address_claims, a) if i != claim_id])
        self._set_ids(self.domain_claims, c.domain, [i for i in self._ids(self.domain_claims, c.domain)
                                                     if i != claim_id])

    def _domain_event(self, domain: str, event: dict) -> None:
        hist = json.loads(self.domain_history.get(domain, "[]"))
        hist.append(event)
        self.domain_history[domain] = json.dumps(hist[-DOMAIN_HISTORY_LIMIT:])

    def _end(self, claim_id: int, c: Claim, state: str, reason: str, now_iso: str) -> None:
        was_owner = self.domain_owner.get(c.domain, "") == str(claim_id)
        c.state = state
        c.ended_at = now_iso
        c.ended_reason = reason[:80]
        self._drop_open(claim_id, c)
        if was_owner:
            self.domain_owner[c.domain] = ""
            self._bump("owned_domains", -1)

    def _nonce_dead(self, c: Claim, now: datetime) -> bool:
        return c.state == CL_PENDING and now >= _from_iso(c.nonce_expires_at)

    def _prune_dead(self, ids: list, now: datetime) -> list:
        return [i for i in ids if not self._nonce_dead(self.claims[str(i)], now)]

    def _fresh_until(self, c: Claim) -> str:
        if not c.last_verified_at:
            return ""
        return _iso(_from_iso(c.last_verified_at) + timedelta(hours=int(self.proof_ttl_hours)))

    def _is_fresh(self, c: Claim, now: datetime, max_age_hours: int) -> bool:
        if c.state != CL_VERIFIED or not c.last_verified_at:
            return False
        ttl = int(self.proof_ttl_hours)
        age = ttl if max_age_hours <= 0 else min(ttl, max_age_hours)
        return now - _from_iso(c.last_verified_at) <= timedelta(hours=age)

    # ----- claims

    @gl.public.write
    def claim(self, domain: str) -> dict:
        """Open a claim for `domain` by the caller. Returns the nonce and exactly what to publish."""
        d = _check_domain(domain)
        who = gl.message.sender_address
        key = who.as_hex.lower()
        now = _now()
        if int(self.claim_count) >= MAX_CLAIMS:
            raise gl.vm.UserError(f"[LIMIT] the registry holds at most {MAX_CLAIMS} claims")
        mine = self._prune_dead(self._ids(self.address_claims, key), now)
        for i in mine:
            if self.claims[str(i)].domain == d:
                raise gl.vm.UserError(f"[DUPLICATE] you already have open claim {i} for this domain; "
                                      f"call verify({i}) instead")
        last = self.last_claim_at.get(key, "")
        if last and now < _from_iso(last) + timedelta(seconds=MIN_CLAIM_INTERVAL_S):
            raise gl.vm.UserError(f"[TOO_SOON] one new claim per {MIN_CLAIM_INTERVAL_S} seconds per address")
        if len(mine) >= MAX_OPEN_PER_ADDRESS:
            raise gl.vm.UserError(f"[LIMIT] at most {MAX_OPEN_PER_ADDRESS} open claims per address")
        dom_ids = self._prune_dead(self._ids(self.domain_claims, d), now)
        pending = [i for i in dom_ids if self.claims[str(i)].state == CL_PENDING]
        if len(pending) >= MAX_PENDING_PER_DOMAIN:
            raise gl.vm.UserError(f"[LIMIT] at most {MAX_PENDING_PER_DOMAIN} pending claims per domain")
        cid = int(self.claim_count) + 1
        now_iso = _iso(now)
        nonce = _make_nonce(gl.message.contract_address.as_hex, cid, d, key, now_iso)
        expires = _iso(now + timedelta(hours=int(self.claim_ttl_hours)))
        self.claim_count = u256(cid)
        self.claims[str(cid)] = Claim(
            domain=d, claimant=who, nonce=nonce, state=CL_PENDING, created_at=now_iso, nonce_expires_at=expires,
            check_count=u256(0), last_checked_at="", last_status="", last_reason="", last_method="",
            last_body_sha256="", first_verified_at="", last_verified_at="", ended_at="", ended_reason="",
        )
        self.claim_history[str(cid)] = "[]"
        mine.append(cid)
        self._set_ids(self.address_claims, key, mine)
        dom_ids.append(cid)
        self._set_ids(self.domain_claims, d, dom_ids)
        self.last_claim_at[key] = now_iso
        self._domain_event(d, {"event": "CLAIMED", "claim_id": cid, "address": key, "at": now_iso})
        self._bump("claims")
        return {
            "claim_id": cid,
            "domain": d,
            "nonce": nonce,
            "nonce_expires_at": expires,
            "file_url": _proof_url(d),
            "file_body": _expected_file(key, nonce, int(self.chain_id), d),
            "dns_name": DNS_PREFIX + d if self.dns_fallback else "",
            "dns_txt": _expected_txt(key, nonce) if self.dns_fallback else "",
        }

    def _run_check(self, claim_id: int, c: Claim, now: datetime) -> dict:
        if c.last_checked_at and now < _from_iso(c.last_checked_at) + timedelta(seconds=MIN_CHECK_INTERVAL_S):
            raise gl.vm.UserError(f"[TOO_SOON] one check per {MIN_CHECK_INTERVAL_S // 60} minutes per claim")
        domain, claimant_hex, nonce = c.domain, c.claimant.as_hex.lower(), c.nonce
        chain_id, dns = int(self.chain_id), bool(self.dns_fallback)

        def leader_fn() -> dict:
            return _check(domain, claimant_hex, nonce, chain_id, dns)

        def validator_fn(leader_res) -> bool:
            if not isinstance(leader_res, gl.vm.Return):
                return False
            return _agree(leader_res.calldata, _check(domain, claimant_hex, nonce, chain_id, dns))

        return gl.vm.run_nondet_unsafe(leader_fn, validator_fn)

    def _apply(self, claim_id: int, c: Claim, r: dict, now: datetime, caller: str) -> dict:
        now_iso = _iso(now)
        before = c.state
        c.check_count = u256(int(c.check_count) + 1)
        c.last_checked_at = now_iso
        c.last_status = r["status"]
        c.last_reason = r["reason"]
        c.last_method = r["method"]
        c.last_body_sha256 = r["body_sha256"]
        self._bump("checks")
        self._bump("checks_" + r["status"].lower())
        transferred_from = 0
        if r["status"] == ST_VERIFIED:
            if not c.first_verified_at:
                c.first_verified_at = now_iso
            c.last_verified_at = now_iso
            if before == CL_PENDING:
                prev = self.domain_owner.get(c.domain, "")
                if prev and prev != str(claim_id):
                    old = self.claims[prev]
                    transferred_from = int(prev)
                    self._end(int(prev), old, CL_SUPERSEDED, f"newer verified claim {claim_id}", now_iso)
                    self._bump("transfers")
                c.state = CL_VERIFIED
                self.domain_owner[c.domain] = str(claim_id)
                self._bump("owned_domains")
                self._domain_event(c.domain, {
                    "event": "TRANSFERRED" if transferred_from else "VERIFIED", "claim_id": claim_id,
                    "address": c.claimant.as_hex.lower(), "from_claim": transferred_from, "method": r["method"],
                    "at": now_iso})
        elif before == CL_VERIFIED and r["status"] in (ST_NOT_FOUND, ST_MISMATCH):
            self._end(claim_id, c, CL_REVOKED, f"{r['status']}:{r['reason']}", now_iso)
            self._bump("revocations")
            self._domain_event(c.domain, {"event": "REVOKED", "claim_id": claim_id,
                                          "address": c.claimant.as_hex.lower(), "reason": r["reason"],
                                          "at": now_iso})
        entry = {
            "n": int(c.check_count), "at": now_iso, "by": caller, "status": r["status"], "reason": r["reason"],
            "method": r["method"], "address": r["address"], "nonce": r["nonce"], "body_sha256": r["body_sha256"],
            "http_status": int(r["http_status"]), "state_before": before, "state_after": c.state,
        }
        if transferred_from:
            entry["superseded_claim"] = transferred_from
        hist = json.loads(self.claim_history.get(str(claim_id), "[]"))
        hist.append(entry)
        self.claim_history[str(claim_id)] = json.dumps(hist[-CLAIM_HISTORY_LIMIT:])
        out = dict(entry)
        out["claim_id"] = claim_id
        out["domain"] = c.domain
        out["fresh_until"] = self._fresh_until(c) if c.state == CL_VERIFIED else ""
        return out

    @gl.public.write
    def verify(self, claim_id: int) -> dict:
        """Anyone may call. PENDING: try to prove the claim (nonce must not be expired).
        VERIFIED: re-verify (refreshes freshness, or revokes if the proof is gone/changed)."""
        c = self._claim(claim_id)
        if c.state in FINAL_STATES:
            raise gl.vm.UserError(f"[FINAL] claim is {c.state}; open a new claim")
        now = _now()
        if self._nonce_dead(c, now):
            raise gl.vm.UserError("[EXPIRED] the claim nonce expired before it was verified; open a new claim")
        r = self._run_check(claim_id, c, now)
        return self._apply(claim_id, c, r, now, gl.message.sender_address.as_hex.lower())

    @gl.public.write
    def recheck(self, claim_id: int) -> dict:
        """Anyone may call on a VERIFIED claim: if the proof was removed or changed, the claim is REVOKED."""
        c = self._claim(claim_id)
        if c.state != CL_VERIFIED:
            raise gl.vm.UserError("[INVALID] only VERIFIED claims can be rechecked")
        now = _now()
        r = self._run_check(claim_id, c, now)
        return self._apply(claim_id, c, r, now, gl.message.sender_address.as_hex.lower())

    @gl.public.write
    def release(self, claim_id: int) -> dict:
        """The claimant withdraws a PENDING claim or gives up a VERIFIED binding."""
        c = self._claim(claim_id)
        if gl.message.sender_address != c.claimant:
            raise gl.vm.UserError("[FORBIDDEN] only the claimant can release a claim")
        if c.state in FINAL_STATES:
            raise gl.vm.UserError(f"[FINAL] claim is already {c.state}")
        now_iso = _iso(_now())
        was = c.state
        self._end(claim_id, c, CL_RELEASED, "released by claimant", now_iso)
        self._bump("releases")
        if was == CL_VERIFIED:
            self._domain_event(c.domain, {"event": "RELEASED", "claim_id": claim_id,
                                          "address": c.claimant.as_hex.lower(), "at": now_iso})
        return {"claim_id": claim_id, "state": c.state}

    # ----- views

    def _view(self, claim_id: int, c: Claim, now: datetime) -> dict:
        key = c.claimant.as_hex.lower()
        return {
            "id": claim_id,
            "domain": c.domain,
            "claimant": key,
            "nonce": c.nonce,
            "state": c.state,
            "created_at": c.created_at,
            "nonce_expires_at": c.nonce_expires_at,
            "nonce_expired": self._nonce_dead(c, now),
            "check_count": int(c.check_count),
            "last_checked_at": c.last_checked_at,
            "last_status": c.last_status,
            "last_reason": c.last_reason,
            "last_method": c.last_method,
            "last_body_sha256": c.last_body_sha256,
            "first_verified_at": c.first_verified_at,
            "last_verified_at": c.last_verified_at,
            "fresh_until": self._fresh_until(c),
            "fresh": self._is_fresh(c, now, 0),
            "is_owner": self.domain_owner.get(c.domain, "") == str(claim_id),
            "ended_at": c.ended_at,
            "ended_reason": c.ended_reason,
            "file_url": _proof_url(c.domain),
            "file_body": _expected_file(key, c.nonce, int(self.chain_id), c.domain),
            "dns_name": DNS_PREFIX + c.domain if self.dns_fallback else "",
            "dns_txt": _expected_txt(key, c.nonce) if self.dns_fallback else "",
        }

    @gl.public.view
    def get_claim(self, claim_id: int) -> dict:
        return self._view(claim_id, self._claim(claim_id), _now())

    @gl.public.view
    def get_claim_history(self, claim_id: int) -> list:
        """Checks of one claim, newest first (bounded)."""
        self._claim(claim_id)
        hist = json.loads(self.claim_history.get(str(claim_id), "[]"))
        hist.reverse()
        return hist

    @gl.public.view
    def list_claims(self, offset: int, limit: int) -> list:
        total = int(self.claim_count)
        start = max(1, int(offset) + 1)
        end = min(total, int(offset) + max(0, min(int(limit), 50)))
        now = _now()
        return [self._view(i, self.claims[str(i)], now) for i in range(start, end + 1)]

    @gl.public.view
    def owner_of(self, domain: str) -> str:
        """Address of the domain's current verified owner, '' if none or the proof is no longer fresh."""
        d = _normalize_domain(domain)
        cid = self.domain_owner.get(d, "")
        if not cid:
            return ""
        c = self.claims[cid]
        return c.claimant.as_hex.lower() if self._is_fresh(c, _now(), 0) else ""

    @gl.public.view
    def is_verified(self, domain: str, address: str, max_age_hours: int) -> bool:
        """True iff `address` is the domain's active owner and was verified within
        min(max_age_hours, proof_ttl_hours) hours (max_age_hours <= 0 means the contract TTL)."""
        d = _normalize_domain(domain)
        cid = self.domain_owner.get(d, "")
        if not cid or ADDRESS_RE.match(str(address or "").strip()) is None:
            return False
        c = self.claims[cid]
        if c.claimant.as_hex.lower() != str(address).strip().lower():
            return False
        return self._is_fresh(c, _now(), int(max_age_hours))

    @gl.public.view
    def get_domain(self, domain: str) -> dict:
        d = _normalize_domain(domain)
        cid = self.domain_owner.get(d, "")
        now = _now()
        owner = self._view(int(cid), self.claims[cid], now) if cid else {}
        return {
            "domain": d,
            "valid_name": _domain_error(d) == "",
            "owner": owner.get("claimant", "") if owner.get("fresh") else "",
            "owner_claim": owner,
            "open_claims": self._prune_dead(self._ids(self.domain_claims, d), now),
            "history": list(reversed(json.loads(self.domain_history.get(d, "[]")))),
        }

    @gl.public.view
    def domains_of(self, address: str) -> list:
        """Domains for which `address` holds the active VERIFIED claim (fresh or not; see `fresh`)."""
        key = str(address or "").strip().lower()
        if ADDRESS_RE.match(key) is None:
            raise gl.vm.UserError("[INVALID] address must be 0x + 40 hex characters")
        now = _now()
        out = []
        for i in self._ids(self.address_claims, key):
            c = self.claims[str(i)]
            if c.state == CL_VERIFIED and self.domain_owner.get(c.domain, "") == str(i):
                out.append({"domain": c.domain, "claim_id": i, "last_verified_at": c.last_verified_at,
                            "fresh_until": self._fresh_until(c), "fresh": self._is_fresh(c, now, 0)})
        return out

    @gl.public.view
    def claims_of(self, address: str) -> list:
        """Open (pending or verified) claims of `address`."""
        key = str(address or "").strip().lower()
        now = _now()
        return [self._view(i, self.claims[str(i)], now) for i in self._ids(self.address_claims, key)]

    @gl.public.view
    def check_domain_name(self, domain: str) -> dict:
        """Dry-run the normalization rules: {'domain': normalized, 'ok': bool, 'error': str}."""
        d = _normalize_domain(domain)
        err = _domain_error(d)
        return {"domain": d, "ok": err == "", "error": err}

    @gl.public.view
    def get_stats(self) -> dict:
        out = {"claims": int(self.claim_count)}
        for k in ("checks", "checks_verified", "checks_mismatch", "checks_not_found", "checks_unreadable",
                  "owned_domains", "transfers", "revocations", "releases"):
            out[k] = int(self.stats.get(k, u256(0)))
        return out

    @gl.public.view
    def get_config(self) -> dict:
        return {"chain_id": int(self.chain_id), "proof_ttl_hours": int(self.proof_ttl_hours),
                "claim_ttl_hours": int(self.claim_ttl_hours), "dns_fallback": bool(self.dns_fallback),
                "well_known_path": WELL_KNOWN_PATH, "dns_prefix": DNS_PREFIX, "doh_url": DOH_URL,
                "min_check_interval_s": MIN_CHECK_INTERVAL_S, "min_claim_interval_s": MIN_CLAIM_INTERVAL_S,
                "max_open_per_address": MAX_OPEN_PER_ADDRESS, "max_pending_per_domain": MAX_PENDING_PER_DOMAIN,
                "max_body_bytes": MAX_BODY_BYTES, "claim_history_limit": CLAIM_HISTORY_LIMIT,
                "domain_history_limit": DOMAIN_HISTORY_LIMIT}
