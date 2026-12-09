// Authorization ledger. Records what the owner has authorized, per project and scope.
// Limits (stated, not hidden): the tool cannot prove that a human typed a grant, and a file the agent can edit can be
// forged. The ledger is therefore tamper-EVIDENT (hash chain, expiry, optional plan binding, canonical targets) and the
// installer recommends permission rules that deny the agent write access to it. See docs/project-migration/security.md.
import { createHash } from "node:crypto";
import { existsSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { PmError, nowIso, randomId, readJson, writeJson } from "./util.mjs";
import { withLock } from "./lock.mjs";

export const authzPath = (claudeDir) => join(claudeDir, "state", "authorizations.json");
const headPath = (claudeDir) => join(claudeDir, "state", "authorizations.head.json");
export const load = (claudeDir) => readJson(authzPath(claudeDir), { schema: 2, entries: [] });

const PLAN_BOUND = new Set(["layout", "accept-drift"]);
const SCOPES = /^(layout|accept-drift|global-install|pin:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;
const DEFAULT_TTL_DAYS = 30;

// Canonical project identity: real path (links and short names resolved), case-folded on Windows.
export function canon(p) {
  let r = resolve(p);
  try { if (existsSync(r)) r = realpathSync.native(r); } catch { /* keep resolved */ }
  return process.platform === "win32" ? r.toLowerCase() : r;
}
const seal = (e) => { const { entrySha, ...rest } = e; return createHash("sha256").update(JSON.stringify(rest, Object.keys(rest).sort())).digest("hex"); };

// Verify the whole chain. Returns { ok, problems }. Any broken link makes every later entry untrusted.
export function verifyChain(claudeDir) {
  const problems = [];
  let prev = null;
  for (const e of load(claudeDir).entries) {
    if (e.prev !== prev) problems.push(`${e.id}: chain broken (entry removed, reordered or inserted)`);
    if (e.entrySha !== seal(e)) problems.push(`${e.id}: contents do not match their seal (edited after being recorded)`);
    prev = e.entrySha;
  }
  // A separate head record makes silent truncation of the newest entries (e.g. dropping a revocation) detectable.
  const entries = load(claudeDir).entries;
  const head = readJson(headPath(claudeDir));
  if (entries.length && !head) problems.push("head record missing (ledger tail cannot be confirmed)");
  else if (head && (head.count !== entries.length || head.entrySha !== (entries.at(-1)?.entrySha ?? null))) problems.push("head record does not match the ledger (entries were removed or added outside this tool)");
  return { ok: problems.length === 0, problems };
}

function write(claudeDir, ledger) { ledger.schema = 2; writeJson(authzPath(claudeDir), ledger); writeJson(headPath(claudeDir), { count: ledger.entries.length, entrySha: ledger.entries.at(-1)?.entrySha ?? null }); }

export function grant(claudeDir, { target, scope, by, note, planHash = null, ttlDays = DEFAULT_TTL_DAYS }) {
  if (!SCOPES.test(scope)) throw new PmError("BAD_SCOPE", `scope must be layout, accept-drift, global-install or pin:<version>; got ${scope}`);
  if (!by) throw new PmError("BAD_GRANT", "--by is required: cite the owner's instruction (chat date/message or record id)");
  if (PLAN_BOUND.has(scope) && !/^[0-9a-f]{64}$/.test(planHash ?? "")) throw new PmError("BAD_GRANT", `${scope} authorizations must be bound to the exact plan hash (--plan-hash, 64 hex characters) shown by plan`);
  const t = scope === "global-install" ? "global" : canon(target);
  return withLock(join(claudeDir, "state", "authorizations.lock"), "grant", () => {
    const v = verifyChain(claudeDir);
    if (!v.ok) throw new PmError("LEDGER_TAMPERED", `authorization ledger failed its integrity check: ${v.problems[0]}. Nothing was added.`);
    const ledger = load(claudeDir);
    const entry = { id: randomId("auth"), target: t, scope, by, note: note ?? null, planHash, at: nowIso(), expiresAt: new Date(Date.now() + ttlDays * 86400000).toISOString(), revoked: false, prev: ledger.entries.at(-1)?.entrySha ?? null };
    entry.entrySha = seal(entry);
    ledger.entries.push(entry);
    write(claudeDir, ledger);
    return entry;
  }, { waitMs: 5000 });
}

// Revocation appends a new sealed entry; recorded history is never rewritten.
export function revoke(claudeDir, id) {
  return withLock(join(claudeDir, "state", "authorizations.lock"), "revoke", () => {
    const v = verifyChain(claudeDir);
    if (!v.ok) throw new PmError("LEDGER_TAMPERED", `authorization ledger failed its integrity check: ${v.problems[0]}`);
    const ledger = load(claudeDir);
    const e = ledger.entries.find((x) => x.id === id && !x.revokes);
    if (!e) throw new PmError("NOT_FOUND", `authorization ${id} not found`);
    const entry = { id: randomId("auth"), revokes: id, by: "revocation", at: nowIso(), prev: ledger.entries.at(-1).entrySha };
    entry.entrySha = seal(entry);
    ledger.entries.push(entry);
    write(claudeDir, ledger);
    return { ...e, revoked: true, revokedAt: entry.at };
  }, { waitMs: 5000 });
}

// Returns the matching entry, or null. A tampered ledger authorizes nothing.
export function isAuthorized(claudeDir, target, scope, { planHash = null } = {}) {
  if (!verifyChain(claudeDir).ok) return null;
  const t = scope === "global-install" ? "global" : canon(target);
  const entries = load(claudeDir).entries;
  const revoked = new Set(entries.filter((e) => e.revokes).map((e) => e.revokes));
  const now = Date.now();
  return entries.find((e) => !e.revokes && !revoked.has(e.id) && !e.revoked && e.scope === scope && e.target === t
    && (!e.expiresAt || Date.parse(e.expiresAt) > now)
    && (PLAN_BOUND.has(scope) ? Boolean(planHash) && e.planHash === planHash : (!e.planHash || e.planHash === planHash))) ?? null;
}
