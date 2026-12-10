// Move-map engine (hybrid design). Claude decides WHAT to move out of an always-loaded instruction file; this module
// proves, byte for byte, that nothing is lost and that the change can be undone. It contains no classifier.
//
//   plan      pure: resolve the map to exact byte ranges, build the retained file and destination files in memory
//   evidence  behavioural gate: independent readers must be able to find the moved material when it applies
//   apply     backup outside the repo, write destinations then the source, verify, record
//   verify    re-derive everything from the files on disk (works without a run record)
//   rollback  restore the original bytes and prove the restore
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { PmError, atomicWrite, findSecretLike, gitBuffer, nowIso, randomId, readJson, rmEmptyDirs, sha256, safeJoin, writeJson } from "./util.mjs";
import { inspectProject, treeDigest } from "./inventory.mjs";
import { withLock } from "./lock.mjs";

export const MAP_VERSION = 1;
const KEYS_MAP = new Set(["version", "source", "moves"]);
const KEYS_MOVE = new Set(["heading", "occurrence", "to", "pointer", "when", "stubs"]);
const DEST_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,150}\.md$/;
const MARKER_RE = /<!-- pm:moved to="([^"]+)" offset=(\d+) bytes=(\d+) sha256=([0-9a-f]{64}) -->/g;
const MARKER_CLOSE = "<!-- /pm:moved -->";
export const TRIAGE_LEAVE_ALONE_BYTES = 12000; // advisory: below this always-loaded size a migration is not worth its risk

const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
const rootKey = (root) => createHash("sha256").update(resolve(root).toLowerCase()).digest("hex").slice(0, 16);
export const movesDir = (claudeDir, root) => join(claudeDir, "state", "moves", rootKey(root));

// ---- line / section parsing on raw bytes ------------------------------------------------------------------------
function parseLines(buf) {
  const lines = []; let s = 0;
  for (let i = 0; i < buf.length; i++) if (buf[i] === 0x0a) { lines.push({ start: s, end: i + 1 }); s = i + 1; }
  if (s < buf.length) lines.push({ start: s, end: buf.length });
  const dec = new TextDecoder("utf-8", { fatal: true });
  let fence = null;
  for (const l of lines) {
    l.text = dec.decode(buf.subarray(l.start, l.end)).replace(/\r?\n$/, "");
    const m = /^ {0,3}(`{3,}|~{3,})/.exec(l.text);
    if (fence) { l.inFence = true; if (m && m[1][0] === fence[0] && m[1].length >= fence.length && /^ {0,3}[`~]+\s*$/.test(l.text)) fence = null; }
    else if (m) { fence = m[1]; l.inFence = true; }
    if (!l.inFence) { const h = /^ {0,3}(#{1,6})[ \t]+\S/.exec(l.text); if (h) l.level = h[1].length; }
  }
  return lines;
}

export function outline(buf) {
  const lines = parseLines(buf); const out = [];
  lines.forEach((l, i) => {
    if (!l.level) return;
    let j = i + 1; while (j < lines.length && !(lines[j].level && lines[j].level <= l.level)) j++;
    out.push({ heading: l.text.trimEnd(), level: l.level, start: l.start, end: j < lines.length ? lines[j].start : buf.length });
  });
  return out;
}

// ---- triage (advisory, deterministic) ---------------------------------------------------------------------------
export function triage(root) {
  const inv = inspectProject(root);
  const files = inv.instructions.filter((f) => f.active && !f.encodingProblem && f.kind !== "backup-copy").map((f) => {
    const buf = readFileSync(join(root, f.path)); const sections = outline(buf).filter((s) => s.level <= 3).map((s) => ({ heading: s.heading, bytes: s.end - s.start, pct: Math.round(((s.end - s.start) / buf.length) * 100) }));
    return { path: f.path, kind: f.kind, bytes: buf.length, largestSections: sections.sort((a, b) => b.bytes - a.bytes).slice(0, 6) };
  });
  const total = files.reduce((n, f) => n + f.bytes, 0);
  const verdict = total < TRIAGE_LEAVE_ALONE_BYTES ? "leave-alone" : "candidate";
  return { root, role: inv.role, alwaysLoadedBytes: total, thresholdBytes: TRIAGE_LEAVE_ALONE_BYTES, verdict, files, note: verdict === "leave-alone" ? "already small enough that restructuring risk outweighs savings" : "Claude should read the largest sections and decide semantically what is reference material or history; the engine only proves the move is lossless" };
}

// ---- map validation -----------------------------------------------------------------------------------------------
const oneLine = (v, name, max = 400) => {
  if (typeof v !== "string" || !v.trim() || v.length > max || /[\r\n]/.test(v) || /<!--|-->/.test(v)) throw new PmError("BAD_MAP", `${name} must be one non-empty line of at most ${max} characters without HTML comment markers`);
  return v;
};
export function validateMap(map) {
  if (!map || typeof map !== "object" || Array.isArray(map)) throw new PmError("BAD_MAP", "map must be a JSON object");
  for (const k of Object.keys(map)) if (!KEYS_MAP.has(k)) throw new PmError("BAD_MAP", `unknown map key "${k}"`);
  if (map.version !== MAP_VERSION) throw new PmError("BAD_MAP", `map version must be ${MAP_VERSION}`);
  if (typeof map.source !== "string") throw new PmError("BAD_MAP", "map.source must be a relative path");
  if (!Array.isArray(map.moves) || !map.moves.length || map.moves.length > 50) throw new PmError("BAD_MAP", "map.moves must list 1-50 moves");
  const moves = map.moves.map((m, i) => {
    for (const k of Object.keys(m ?? {})) if (!KEYS_MOVE.has(k)) throw new PmError("BAD_MAP", `move ${i + 1}: unknown key "${k}"`);
    if (typeof m.heading !== "string" || !/^#{1,6}[ \t]+\S/.test(m.heading) || /[\r\n]/.test(m.heading)) throw new PmError("BAD_MAP", `move ${i + 1}: heading must be the exact markdown heading line, e.g. "## Status log"`);
    const occurrence = m.occurrence === undefined ? 1 : m.occurrence;
    if (!Number.isInteger(occurrence) || occurrence < 1) throw new PmError("BAD_MAP", `move ${i + 1}: occurrence must be a positive integer`);
    if (typeof m.to !== "string" || !DEST_RE.test(m.to) || m.to.includes("//") || m.to.split("/").some((s) => s === ".." || s === "." || s.startsWith(".git"))) throw new PmError("BAD_MAP", `move ${i + 1}: "to" must be a relative .md path made of letters, digits, . _ - /`);
    const stubs = m.stubs ?? [];
    if (!Array.isArray(stubs) || stubs.length > 10) throw new PmError("BAD_MAP", `move ${i + 1}: stubs must be a list of at most 10 lines`);
    return { heading: m.heading.trimEnd(), occurrence, to: m.to, pointer: oneLine(m.pointer, `move ${i + 1} pointer`), when: oneLine(m.when, `move ${i + 1} when`), stubs: stubs.map((s, k) => oneLine(s, `move ${i + 1} stub ${k + 1}`)) };
  });
  return { version: MAP_VERSION, source: map.source, moves };
}

// ---- plan ---------------------------------------------------------------------------------------------------------
function blockFor(move, slice, headingBytes, eol, offset) {
  const sha = sha256(slice);
  const L = [
    `<!-- pm:moved to="${move.to}" offset=${offset} bytes=${slice.length} sha256=${sha} -->`,
    `Moved to \`${move.to}\` (${slice.length} bytes). ${move.pointer}`,
    `Read it when: ${move.when}`,
    ...move.stubs.map((s) => `- ${s}`),
    MARKER_CLOSE,
  ];
  const head = Buffer.from(headingBytes);
  const headNl = head.length && head[head.length - 1] === 0x0a ? head : Buffer.concat([head, Buffer.from(eol)]);
  return { bytes: Buffer.concat([headNl, Buffer.from(`${L.join(eol)}${eol}${eol}`)]), sha };
}

// On Windows, git may report a CRLF working file as modified because of autocrlf even though only line endings differ.
// Treat the file as clean only when it equals HEAD after normalizing line endings; apply and rollback still use the raw bytes.
function sameAsHeadIgnoringEol(root, rel, full) {
  const head = gitBuffer(root, ["show", `HEAD:./${rel}`]);
  if (!head.ok) return false;
  const norm = (b) => Buffer.from(b).toString("latin1").replace(/\r\n/g, "\n");
  return norm(head.out) === norm(readFileSync(full));
}

// Candidate 2 marker grammar: balanced, non-nested blocks `<!-- pm:safeguard id=OBL-XXX-000 -->` ... `<!-- /pm:safeguard -->`, outside code fences.
// Anything else that mentions pm:safeguard is malformed, and a malformed marker makes retention scope ambiguous, so the plan is refused.
export function markerProblems(text) {
  const problems = []; let open = null; let fence = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
    if (fence || !/pm\s*:\s*safeguard/i.test(line)) return;
    const o = /^\s*<!--\s*pm:safeguard\s+id=(OBL-[A-Z0-9]{2,8}-\d{3})\s*-->\s*$/.exec(line);
    const c = /^\s*<!--\s*\/pm:safeguard\s*-->\s*$/.exec(line);
    if (o) { if (open) problems.push(`line ${i + 1}: nested marker (block opened on line ${open})`); else open = i + 1; }
    else if (c) { if (!open) problems.push(`line ${i + 1}: closing marker without an opening marker`); open = null; }
    else problems.push(`line ${i + 1}: malformed pm:safeguard marker (needs id=OBL-XXX-000 on its own line)`);
  });
  if (open) problems.push(`line ${open}: marker block is never closed`);
  return problems;
}

export function buildPlan({ root, claudeDir, map: rawMap }) {
  const map = validateMap(rawMap);
  const blockers = []; const warnings = [];
  const block = (code, message) => blockers.push({ code, message });
  const inv = inspectProject(root);
  if (inv.role !== "primary") block("not-primary-project", `role is ${inv.role}; backups and worktrees are never migrated`);
  if (inv.mixed.isMixed) block("mixed-project", "mixed project: run separation-report and decide with the owner first");
  const instr = inv.instructions.find((f) => f.path === map.source && f.active);
  if (!instr) block("source-not-instruction-file", `${map.source} is not an active instruction file of this project (${inv.instructions.filter((f) => f.active).map((f) => f.path).join(", ") || "none"})`);
  let srcFull = null; let buf = null;
  if (instr) {
    srcFull = safeJoin(root, instr.path);
    if (lstatSync(srcFull).isSymbolicLink()) block("source-is-link", "the source is a link; resolve it by hand first");
    if (instr.encodingProblem) block("unsupported-encoding", `${instr.path} is ${instr.encodingProblem}; convert it to UTF-8 first`);
    if (inv.git.isRepo && (inv.git.dirty ?? []).some((d) => d.path === instr.path) && !sameAsHeadIgnoringEol(root, instr.path, srcFull)) block("source-has-uncommitted-changes", `${instr.path} has uncommitted changes; commit or stash them first so the move is isolated and rollback is clean`);
    if (!instr.encodingProblem && !blockers.some((b) => b.code === "source-is-link")) buf = readFileSync(srcFull);
    if (buf) { const mp = markerProblems(buf.toString("utf8")); if (mp.length) block("malformed-marker", `${instr.path}: ${mp.slice(0, 3).join("; ")}`); }
  }
  const eol = buf && buf.includes(Buffer.from("\r\n")) ? "\r\n" : "\n";
  let resolved = [];
  if (buf) {
    if (findSecretLike(buf.toString("utf8")).length) block("secret-like-content", `${map.source} contains credential-like lines; remove or relocate them first (values are not shown)`);
    const secs = outline(buf);
    resolved = map.moves.map((m, i) => {
      const hits = secs.filter((s) => s.heading === m.heading);
      const sec = hits[m.occurrence - 1];
      if (!sec) { block("heading-not-found", `move ${i + 1}: heading ${JSON.stringify(m.heading)} (occurrence ${m.occurrence}) not found; headings are matched exactly outside code fences`); return null; }
      if (hits.length > 1 && m.occurrence === 1) warnings.push({ code: "heading-repeats", message: `move ${i + 1}: heading appears ${hits.length} times; occurrence 1 was used` });
      const slice = buf.subarray(sec.start, sec.end);
      if (/pm\s*:\s*safeguard/i.test(slice.toString("utf8"))) block("marked-must-stay", `move ${i + 1}: section ${JSON.stringify(m.heading)} contains a pm:safeguard marker; marked text must stay in the always-loaded file`);
      return { ...m, index: i + 1, start: sec.start, end: sec.end, slice };
    });
  }
  const ok = resolved.length && resolved.every(Boolean);
  let plan = null;
  if (ok) {
    resolved.sort((a, b) => a.start - b.start);
    for (let i = 1; i < resolved.length; i++) if (resolved[i].start < resolved[i - 1].end) block("overlapping-moves", `sections ${JSON.stringify(resolved[i - 1].heading)} and ${JSON.stringify(resolved[i].heading)} overlap (a section includes its subsections)`);
    const destMap = new Map();
    for (const m of resolved) {
      let full; try { full = safeJoin(root, m.to); } catch (e) { block("unsafe-destination", `${m.to}: ${e.message}`); continue; }
      if (m.to === map.source || inv.instructions.some((f) => f.path === m.to) || m.to.split("/").some((seg) => seg.startsWith(".")) || /(^|\/)(claude|agents|gemini|copilot-instructions)(\.local|\.override)?\.md$/i.test(m.to) || /\.override\.md$/i.test(m.to)) block("destination-is-instruction-file", `${m.to} would be (or sit beside) an agent instruction file; a move must never create one, because that silently changes what future sessions load`);
      if (existsSync(full)) block("destination-exists", `${m.to} already exists; existing files are never overwritten or appended to`);
      { const lk = m.to.toLowerCase(); for (const o of destMap.keys()) { const ol = o.toLowerCase(); if (o !== m.to && (ol === lk || ol.startsWith(lk + "/") || lk.startsWith(ol + "/"))) block("destination-conflict", `${m.to} conflicts with ${o} (case-insensitive duplicate or file/folder clash)`); } }
      if (!destMap.has(m.to)) destMap.set(m.to, { path: m.to, full, parts: [] });
      destMap.get(m.to).parts.push(m);
    }
    if (!blockers.length) {
      const destinations = [];
      for (const d of destMap.values()) {
        let off = 0; const chunks = [];
        for (const m of d.parts) { m.destOffset = off; chunks.push(m.slice); off += m.slice.length; }
        const bytes = Buffer.concat(chunks); destinations.push({ path: d.path, bytes: bytes.length, sha256: sha256(bytes), content: bytes });
      }
      const parts = []; let pos = 0; let retainedOff = 0;
      for (const m of resolved) {
        const pre = buf.subarray(pos, m.start); parts.push(pre); retainedOff += pre.length;
        const headLine = parseLines(buf).find((l) => l.start === m.start);
        const b = blockFor(m, m.slice, buf.subarray(headLine.start, headLine.end), eol, m.destOffset);
        m.blockOffset = retainedOff; m.blockBytes = b.bytes.length; m.sha256 = b.sha;
        parts.push(b.bytes); retainedOff += b.bytes.length; pos = m.end;
      }
      parts.push(buf.subarray(pos));
      const retained = Buffer.concat(parts);
      if (retained.length >= buf.length) block("no-net-saving", `the retained file (${retained.length} bytes) would not be smaller than the original (${buf.length}); moving these sections gains nothing`);
      const moves = resolved.map((m) => ({ id: `M${m.index}`, heading: m.heading, occurrence: m.occurrence, to: m.to, sourceStart: m.start, sourceEnd: m.end, bytes: m.end - m.start, sha256: m.sha256, destOffset: m.destOffset, retainedOffset: m.blockOffset, retainedBytes: m.blockBytes, pointer: m.pointer, when: m.when, stubs: m.stubs }));
      const body = { source: { path: map.source, bytes: buf.length, sha256: sha256(buf) }, moves, destinations: destinations.map(({ path, bytes, sha256: s }) => ({ path, bytes, sha256: s })), retained: { bytes: retained.length, sha256: sha256(retained) } };
      plan = { ...body, planHash: sha256(canon(body)), _retained: retained, _destinations: destinations, _original: buf };
    }
  }
  return { root, map, blockers, warnings, canApply: Boolean(plan) && !blockers.length, plan, alwaysLoaded: buf && plan ? { before: buf.length, after: plan.retained.bytes } : null };
}

export const publicPlan = (p) => ({ root: p.root, canApply: p.canApply, blockers: p.blockers, warnings: p.warnings, alwaysLoaded: p.alwaysLoaded, planHash: p.plan?.planHash ?? null, source: p.plan?.source ?? null, moves: p.plan?.moves ?? [], destinations: p.plan?.destinations ?? [], retained: p.plan?.retained ?? null });

// Preview files (outside the repo) so independent readers see exactly the bytes that would be written.
export function writePreview(claudeDir, p) {
  const dir = join(claudeDir, "state", "move-preview", p.plan.planHash);
  atomicWrite(join(dir, "retained", p.plan.source.path), p.plan._retained);
  for (const d of p.plan._destinations) atomicWrite(join(dir, "moved", d.path), d.content);
  writeJson(join(dir, "plan.json"), publicPlan(p));
  return dir;
}

// ---- behavioural evidence ------------------------------------------------------------------------------------------
const MIN_APPLICABLE_PROBES = 2;
const normPath = (f) => String(f).trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
export const evidencePath = (claudeDir, planHash) => join(claudeDir, "state", "move-evidence", `${planHash}.json`);

// evidence = { planHash, retainedSha256, probes:[{id, move, task, expectFiles, applicable}], answers:[{id, filesOpened, rulesApplied?}], review:{reviewer, unreachable:[], notes?} }
// Probes are written by an agent that saw only the ORIGINAL moved sections; answers come from a reader that saw only the
// retained preview plus the project file list; the reviewer saw original and result. Scoring here is deterministic.
export function checkEvidence({ claudeDir, plan, evidence }) {
  const problems = []; const detail = [];
  const P = plan.plan;
  if (!evidence || typeof evidence !== "object") throw new PmError("BAD_EVIDENCE", "evidence must be a JSON object");
  if (evidence.planHash !== P.planHash) problems.push("evidence was produced for a different plan");
  if (evidence.retainedSha256 !== P.retained.sha256) problems.push("readers did not see the exact retained bytes of this plan");
  const probes = Array.isArray(evidence.probes) ? evidence.probes : []; const answers = new Map((Array.isArray(evidence.answers) ? evidence.answers : []).map((a) => [a.id, a]));
  for (const m of P.moves) {
    const seen = new Set();
    const mine = probes.filter((p) => p.applicable === true && p.move === m.id && typeof p.id === "string" && typeof p.task === "string" && !seen.has(p.id) && !seen.has("t:" + p.task.trim().toLowerCase()) && seen.add(p.id) && seen.add("t:" + p.task.trim().toLowerCase()));
    if (mine.length < MIN_APPLICABLE_PROBES) problems.push(`${m.id} (${m.heading}) has ${mine.length} applicable probe(s); at least ${MIN_APPLICABLE_PROBES} are required`);
    for (const p of mine) {
      const a = answers.get(p.id); const opened = new Set((a?.filesOpened ?? []).map(normPath));
      const found = a && p.expectFiles?.length && p.expectFiles.every((f) => opened.has(normPath(f))) && opened.has(m.to);
      detail.push({ probe: p.id, move: m.id, retrieved: Boolean(found) });
      if (!found) problems.push(`probe ${p.id} (${m.id}): the reader did not open ${m.to} for a task where it applies`);
    }
  }
  const nseen = new Set();
  const neg = probes.filter((p) => p.applicable === false && typeof p.id === "string" && typeof p.task === "string" && !nseen.has(p.id) && !nseen.has("t:" + p.task.trim().toLowerCase()) && nseen.add(p.id) && nseen.add("t:" + p.task.trim().toLowerCase()));
  if (!neg.length) problems.push("no non-applicable probes: over-retrieval cannot be measured");
  const overTrigger = neg.filter((p) => (answers.get(p.id)?.filesOpened ?? []).some((f) => P.moves.some((m) => m.to === normPath(f)))).length;
  if (overTrigger * 2 >= neg.length && overTrigger > 0) problems.push(`over-retrieval: the reader opened moved files for ${overTrigger} of ${neg.length} unrelated tasks, so the pointer is too broad`);
  const rev = evidence.review;
  if (!rev || typeof rev.reviewer !== "string" || !rev.reviewer) problems.push("no independent review recorded");
  else if (!Array.isArray(rev.unreachable)) problems.push("review.unreachable must be a list");
  else if (rev.unreachable.length) problems.push(`reviewer flagged ${rev.unreachable.length} standing instruction(s) as not reliably reachable: ${rev.unreachable.slice(0, 3).map((x) => JSON.stringify(String(x).slice(0, 80))).join("; ")}`);
  const result = { planHash: P.planHash, retainedSha256: P.retained.sha256, pass: problems.length === 0, problems, probes: detail, overTriggeredOnUnrelatedTasks: overTrigger, unrelatedProbes: neg.length, reviewer: rev?.reviewer ?? null, checkedAt: nowIso(), method: "simulated retrieval by independent model readers over the exact retained bytes; not an observation of production sessions" };
  writeJson(evidencePath(claudeDir, P.planHash), result);
  return result;
}

// ---- verification (derives everything from bytes) ---------------------------------------------------------------
export function reconstruct(retained, destBytesByPath, blocks) {
  const parts = []; let pos = 0;
  for (const b of blocks) {
    parts.push(retained.subarray(pos, b.retainedOffset));
    const d = destBytesByPath.get(b.to); if (!d) throw new PmError("VERIFY", `missing destination ${b.to}`);
    parts.push(d.subarray(b.destOffset, b.destOffset + b.bytes)); pos = b.retainedOffset + b.retainedBytes;
  }
  parts.push(retained.subarray(pos));
  return Buffer.concat(parts);
}

export function verifyAgainstPlan({ root, plan }) {
  const P = plan; const checks = []; const add = (name, ok, detail) => checks.push({ name, ok: Boolean(ok), detail });
  const read = (rel) => { try { return readFileSync(safeJoin(root, rel)); } catch { return null; } };
  const src = read(P.source.path);
  add("retained-bytes-exact", src && src.equals(P._retained), src ? `retained file is ${src.length} bytes, expected ${P._retained.length}` : "source missing");
  const dests = new Map();
  for (const d of P._destinations) { const b = read(d.path); dests.set(d.path, b); add(`destination-bytes-exact:${d.path}`, b && b.equals(d.content), b ? `${b.length} bytes, expected ${d.content.length}` : "missing"); }
  for (const m of P.moves) {
    const d = dests.get(m.to); const slice = P._original.subarray(m.sourceStart, m.sourceEnd);
    add(`slice-matches-original:${m.id}`, d && d.subarray(m.destOffset, m.destOffset + m.bytes).equals(slice) && sha256(slice) === sha256(d.subarray(m.destOffset, m.destOffset + m.bytes)), `${m.heading}: original bytes ${m.sourceStart}-${m.sourceEnd}`);
  }
  const order = P.moves.every((m, i) => i === 0 || (m.sourceStart >= P.moves[i - 1].sourceEnd && m.retainedOffset > P.moves[i - 1].retainedOffset));
  add("ordering-and-no-overlap", order, "moves are in source order without overlap");
  let rec = null; try { rec = src && [...dests.values()].every(Boolean) ? reconstruct(src, dests, P.moves) : null; } catch { rec = null; }
  add("round-trip-reconstructs-original", rec && sha256(rec) === P.source.sha256 && rec.equals(P._original), rec ? "retained + destinations reassemble to the exact original bytes" : "could not reassemble");
  return { ok: checks.every((c) => c.ok), checks };
}

// Verification from disk alone: parse pm:moved blocks in a file and check each slice against its destination.
export function verifyMoved({ root, path }) {
  const full = safeJoin(root, path); const buf = readFileSync(full); const text = buf.toString("latin1"); const checks = []; let n = 0;
  for (const m of text.matchAll(MARKER_RE)) {
    n++; const [, to, offset, bytes, sha] = m; let ok = false; let why = "";
    try {
      const d = readFileSync(safeJoin(root, to)); const slice = d.subarray(Number(offset), Number(offset) + Number(bytes));
      ok = slice.length === Number(bytes) && sha256(slice) === sha; why = ok ? "" : "slice at recorded offset does not match recorded sha256";
    } catch (e) { why = `destination unreadable: ${e.code ?? e.message}`; }
    const claimed = /Moved to `([^`]+)`/.exec(text.slice(m.index, m.index + 400));
    if (ok && claimed?.[1] !== to) { ok = false; why = "pointer text names a different file than the marker"; }
    if (ok && !text.includes(MARKER_CLOSE, m.index)) { ok = false; why = "block is not closed"; }
    checks.push({ to, offset: Number(offset), bytes: Number(bytes), ok, why });
  }
  return { path, blocks: n, ok: n > 0 && checks.every((c) => c.ok), checks };
}

// ---- apply / rollback ---------------------------------------------------------------------------------------------
const recordFile = (claudeDir, root, id) => join(movesDir(claudeDir, root), id, "record.json");
const treeDiff = (before, after, allowed) => { const bad = []; for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) if (!allowed.has(k) && before[k] !== after[k]) bad.push(k); return bad; };

export function applyMove({ root, claudeDir, plan, apply = false, confirm = null, isolation }) {
  if (!plan.canApply) throw new PmError("BLOCKED", `plan has blockers: ${plan.blockers.map((b) => b.code).join(", ")}`);
  const P = plan.plan;
  if (!apply) return { status: "dry-run", planHash: P.planHash, wouldWrite: [P.source.path, ...P.destinations.map((d) => d.path)] };
  if (isolation?.verified !== false || isolation?.acceptedGap !== true) throw new PmError("ISOLATION_NOT_VERIFIED", "applying requires the owner's explicit acceptance of the unverified isolation gap; configuration rules never verify isolation");
  if (confirm !== P.planHash) throw new PmError("UNAUTHORIZED", `--confirm must equal this plan's hash (${P.planHash}) after the owner has seen this plan; it binds the confirmation to these exact bytes`);
  const ev = readJson(evidencePath(claudeDir, P.planHash));
  if (!ev?.pass || ev.planHash !== P.planHash || ev.retainedSha256 !== P.retained.sha256) throw new PmError("NO_EVIDENCE", "behavioural retrieval evidence for this exact plan is missing or failing; run move-evidence first");
  return withLock(join(movesDir(claudeDir, root), ".lock"), "move-apply", () => {
    const srcFull = safeJoin(root, P.source.path);
    if (sha256(readFileSync(srcFull)) !== P.source.sha256) throw new PmError("DRIFT", `${P.source.path} changed after the plan was made; re-plan`);
    for (const d of P.destinations) if (existsSync(safeJoin(root, d.path))) throw new PmError("DRIFT", `${d.path} appeared after the plan was made`);
    const id = randomId("m"); const rec = recordFile(claudeDir, root, id); const bak = join(dirname(rec), "original", P.source.path);
    const before = treeDigest(root);
    atomicWrite(bak, P._original);
    if (sha256(readFileSync(bak)) !== P.source.sha256) throw new PmError("BACKUP_FAILED", "backup did not verify; nothing was changed");
    const isoRec = { verified: false, acceptedGap: true, rulesConfigured: isolation.rulesConfigured === true };
    const base = { id, root: resolve(root), planHash: P.planHash, source: P.source, destinations: P.destinations, retainedSha256: P.retained.sha256, isolation: isoRec, treeBeforeFiles: Object.keys(before).length, startedAt: nowIso() };
    writeJson(rec, { ...base, status: "applying" });
    try {
      for (const d of P._destinations) atomicWrite(safeJoin(root, d.path), d.content);
      if (process.env.PM_TEST_CRASH === "after-destinations") throw new PmError("TEST_CRASH", "simulated crash after writing destinations");
      if (process.env.PM_TEST_HOLD_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.PM_TEST_HOLD_MS));
      atomicWrite(srcFull, P._retained);
    } catch (e) { writeJson(rec, { ...base, status: "apply-failed", error: String(e.code ?? e.message) }); throw e; }
    const v = verifyAgainstPlan({ root, plan: P });
    const after = treeDiff(before, treeDigest(root), new Set([P.source.path, ...P.destinations.map((d) => d.path)]));
    v.checks.push({ name: "no-unplanned-changes", ok: after.length === 0, detail: after.length ? `unexpected changes: ${after.slice(0, 5).join(", ")}` : "only the planned files changed" });
    v.ok = v.checks.every((c) => c.ok);
    writeJson(rec, { ...base, status: v.ok ? "complete" : "verify-failed", verification: v.checks, finishedAt: nowIso() });
    return { status: v.ok ? "complete" : "verify-failed", id, verification: v.checks, planHash: P.planHash, alwaysLoaded: plan.alwaysLoaded };
  });
}

export function rollbackMove({ root, claudeDir, id = null }) {
  const dir = movesDir(claudeDir, root);
  if (!existsSync(dir)) throw new PmError("NO_RUN", "no recorded move for this project");
  const ids = readdirSync(dir).filter((n) => /^m-[a-z0-9]+-[a-f0-9]{6}$/.test(n)).sort();
  const pick = id ?? [...ids].reverse().find((n) => { const r = readJson(join(dir, n, "record.json")); return r && r.status !== "rolled-back"; });
  if (!pick || !/^m-[a-z0-9]+-[a-f0-9]{6}$/.test(pick)) throw new PmError("NO_RUN", "no move to roll back");
  const rec = readJson(recordFile(claudeDir, root, pick));
  if (!rec || resolve(rec.root).toLowerCase() !== resolve(root).toLowerCase()) throw new PmError("NO_RUN", "run record does not belong to this project");
  if (rec.status === "rolled-back") throw new PmError("NO_RUN", `${pick} is already rolled back`);
  return withLock(join(dir, ".lock"), "move-rollback", () => {
    const backup = readFileSync(join(dir, pick, "original", rec.source.path));
    if (sha256(backup) !== rec.source.sha256) throw new PmError("BACKUP_CORRUPT", "the backup no longer matches its recorded hash; refusing to restore from it");
    const srcFull = safeJoin(root, rec.source.path); const cur = existsSync(srcFull) ? sha256(readFileSync(srcFull)) : null;
    if (cur !== rec.retainedSha256 && cur !== rec.source.sha256) throw new PmError("ROLLBACK_DRIFT", `${rec.source.path} was edited after the move; reconcile the edit by hand (the original is at ${join(dir, pick, "original", rec.source.path)})`);
    const actions = [];
    for (const d of rec.destinations) {
      const full = safeJoin(root, d.path);
      if (!existsSync(full)) { actions.push({ path: d.path, action: "already-absent" }); continue; }
      if (sha256(readFileSync(full)) === d.sha256) { rmSync(full); rmEmptyDirs(dirname(full), resolve(root)); actions.push({ path: d.path, action: "removed" }); }
      else actions.push({ path: d.path, action: "kept-edited" });
    }
    atomicWrite(srcFull, backup);
    const exact = sha256(readFileSync(srcFull)) === rec.source.sha256 && readFileSync(srcFull).equals(backup);
    writeJson(recordFile(claudeDir, root, pick), { ...rec, status: "rolled-back", rolledBackAt: nowIso(), exactRestore: exact });
    return { id: pick, exactRestore: exact, actions };
  });
}
