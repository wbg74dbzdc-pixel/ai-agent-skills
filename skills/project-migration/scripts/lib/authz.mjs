// Authorization ledger. Records what the owner has authorized, per project and scope. The tool cannot prove that a
// human typed the grant; the ledger makes every authorization explicit, auditable and required before any apply.
import { join, resolve } from "node:path";
import { PmError, nowIso, randomId, readJson, writeJson } from "./util.mjs";
import { withLock } from "./lock.mjs";

export const authzPath = (claudeDir) => join(claudeDir, "state", "authorizations.json");
export const load = (claudeDir) => readJson(authzPath(claudeDir), { schema: 1, entries: [] });

const SCOPES = /^(layout|global-install|pin:\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/;

export function grant(claudeDir, { target, scope, by, note }) {
  if (!SCOPES.test(scope)) throw new PmError("BAD_SCOPE", `scope must be layout, global-install or pin:<version>; got ${scope}`);
  if (!by) throw new PmError("BAD_GRANT", "--by is required: cite the owner's instruction (chat date/message or record id)");
  const t = scope === "global-install" ? "global" : resolve(target);
  return withLock(join(claudeDir, "state", "authorizations.lock"), "grant", () => {
    const ledger = load(claudeDir);
    const entry = { id: randomId("auth"), target: t, scope, by, note: note ?? null, at: nowIso(), revoked: false };
    ledger.entries.push(entry);
    writeJson(authzPath(claudeDir), ledger);
    return entry;
  }, { waitMs: 5000 });
}

export function revoke(claudeDir, id) {
  return withLock(join(claudeDir, "state", "authorizations.lock"), "revoke", () => {
    const ledger = load(claudeDir);
    const e = ledger.entries.find((x) => x.id === id);
    if (!e) throw new PmError("NOT_FOUND", `authorization ${id} not found`);
    e.revoked = true; e.revokedAt = nowIso();
    writeJson(authzPath(claudeDir), ledger);
    return e;
  }, { waitMs: 5000 });
}

export function isAuthorized(claudeDir, target, scope) {
  const t = scope === "global-install" ? "global" : resolve(target);
  return load(claudeDir).entries.find((e) => !e.revoked && e.scope === scope && e.target === t) ?? null;
}
