// Deterministic conversion of instruction documents into modular knowledge files, plus index/search/get.
import { join } from "node:path";
import { isFile, normalizeLine, readJson, readText, safeJoin, sha256, slugify } from "./util.mjs";
import { renderFrontmatter } from "./frontmatter.mjs";

const STOP = new Set("the a an and or of to in for on with is are be by this that it as at from not do if use when then than into any all can will must should".split(" "));

export function splitSections(text) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  let cur = { heading: "Overview", level: 1, start: 1, lines: [], preamble: true };
  let fence = false;
  lines.forEach((line, i) => {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const h = !fence && /^(#{1,2})\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      if (cur.lines.some((l) => l.trim()) || !cur.preamble) sections.push(cur);
      cur = { heading: h[2], level: h[1].length, start: i + 1, lines: [line], preamble: false };
    } else cur.lines.push(line);
  });
  if (cur.lines.some((l) => l.trim())) sections.push(cur);
  sections.forEach((s) => { s.end = s.start + s.lines.length - 1; s.text = s.lines.join("\n").replace(/\n+$/, ""); });
  return sections;
}

const norm = (l) => l.replace(/[\u2018\u2019\u02bc]/g, "'");
const STRICT_TITLE = /^\W*(project\s+)?(safeguards?|guardrails?|rules|constraints|boundaries|non-negotiables?|safety)\b/i;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

// Safeguard-bearing lines: lines matching the profile pattern, every line under a safeguard-titled heading (any depth),
// and the line that follows a very short hit (e.g. a bare "Never" followed by its object). Biased to over-retain.
export function classify(section, profile, isFirstHeading) {
  const headingRe = new RegExp(profile.safeguardHeading, "i");
  const lineRe = new RegExp(profile.safeguardLine, "i");
  const headingHit = headingRe.test(section.heading);
  const hits = new Set();
  let fence = false;
  let safeLevel = null;
  let carry = false;
  section.lines.forEach((raw, i) => {
    const l = norm(raw);
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; return; }
    const h = !fence && HEADING.exec(l);
    if (h) {
      const level = h[1].length;
      if (safeLevel !== null && level <= safeLevel) safeLevel = null;
      if (safeLevel === null && i > 0 && headingRe.test(h[2])) safeLevel = level;
      carry = false;
      return;
    }
    if (!l.trim()) { carry = false; return; }
    const hit = lineRe.test(l);
    if (hit || safeLevel !== null || carry) hits.add(i);
    carry = hit && l.trim().split(/\s+/).length <= 3;
  });
  const exempt = isFirstHeading && !STRICT_TITLE.test(section.heading);
  return { safeguardSection: headingHit && !exempt, safeguardLines: [...hits].sort((a, b) => a - b).map((i) => section.lines[i]) };
}

// Safeguard lines of one document, computed the same way the builder does; verification calls this on the preserved original.
export function safeguardLinesOf(text, profile) {
  const out = [];
  splitSections(text).forEach((sec, idx) => {
    const c = classify(sec, profile, idx === 0 && sec.level === 1 && !sec.preamble);
    for (const l of c.safeguardSection ? sec.lines.filter((x) => x.trim()) : c.safeguardLines) out.push(l.replace(/\s+$/, ""));
  });
  return out;
}

export function termsOf(text, limit = 48) {
  const freq = new Map();
  for (const w of text.toLowerCase().match(/[\p{L}][\p{L}\p{N}_-]{2,}/gu) ?? []) if (!STOP.has(w)) freq.set(w, (freq.get(w) ?? 0) + 1);
  return [...freq].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, limit).map(([w]) => w);
}

// Build knowledge files from instruction sources. Returns files to write plus the safeguard/pin material for the minimal instruction file.
export function buildKnowledge({ sources, profile, pinLines }) {
  const knowledge = [];
  const safeguards = [];
  const seenIds = new Set();
  const seenSafe = new Set();
  const conflicts = [];
  const headingIndex = new Map();
  for (const src of sources) {
    const sections = splitSections(src.text);
    sections.forEach((sec, idx) => {
      const c = classify(sec, profile, idx === 0 && sec.level === 1 && !sec.preamble);
      let id = `K-${slugify(src.path.replace(/\.md$/i, ""))}-${slugify(sec.heading)}`;
      const body = sec.text;
      const bodySha = sha256(body);
      const prior = headingIndex.get(slugify(sec.heading));
      if (prior && prior.sha !== bodySha && prior.src !== src.path) conflicts.push({ heading: sec.heading, files: [prior.src, src.path] });
      headingIndex.set(slugify(sec.heading), { sha: bodySha, src: src.path });
      if (seenIds.has(id)) id = `${id}-${bodySha.slice(0, 6)}`;
      seenIds.add(id);
      const rel = `${profile.knowledgeDir}/${id.slice(2)}.md`;
      const front = renderFrontmatter({
        id, title: sec.heading, kind: "instruction-section", source: `${src.path}#L${sec.start}-L${sec.end}`,
        source_sha: src.sha, section_sha: bodySha, safeguard: c.safeguardSection || c.safeguardLines.length > 0 ? "retained-in-instructions" : "no",
      });
      knowledge.push({ id, path: rel, title: sec.heading, kind: "instruction-section", content: `${front}\n${body}\n`, source: src.path, terms: termsOf(body), summary: body.split("\n").find((l, i) => i > 0 && l.trim() && !l.startsWith("#"))?.trim().slice(0, 160) ?? "" });
      const keep = c.safeguardSection ? sec.lines.filter((l) => l.trim()) : c.safeguardLines;
      for (const l of keep) {
        const n = normalizeLine(l);
        if (n && !seenSafe.has(n)) { seenSafe.add(n); safeguards.push(l.replace(/\s+$/, "")); }
      }
    });
  }
  const pins = [];
  const seenPin = new Set();
  for (const l of pinLines) { const n = normalizeLine(l); if (!seenPin.has(n)) { seenPin.add(n); pins.push(l.replace(/\s+$/, "")); } }
  return { knowledge, safeguards, pins, conflicts };
}

export function indexEntryFromFile(root, rel, kind) {
  const text = readText(join(root, rel));
  const title = /^#\s+(.+)$/m.exec(text)?.[1] ?? rel;
  return { id: `S-${slugify(rel)}`, path: rel, title, kind, sha: sha256(text), bytes: Buffer.byteLength(text), terms: termsOf(text), summary: text.split("\n").find((l) => l.trim() && !l.startsWith("#") && !l.startsWith("---"))?.trim().slice(0, 160) ?? "" };
}

export function finalizeIndex(entries, profileId) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : 1));
  return { schema: 1, profile: profileId, count: sorted.length, entries: sorted };
}

export function buildIndex({ knowledge, extraEntries, profileId }) {
  const entries = [
    ...knowledge.map((k) => ({ id: k.id, path: k.path, title: k.title, kind: k.kind, source: k.source, sha: sha256(k.content), bytes: Buffer.byteLength(k.content), terms: k.terms, summary: k.summary })),
    ...extraEntries,
  ];
  return finalizeIndex(entries, profileId);
}

export function search(root, indexFile, query, { limit = 5 } = {}) {
  const index = readJson(join(root, indexFile));
  if (!index) return { ok: false, error: `index not found: ${indexFile}`, results: [] };
  const qTerms = (query.toLowerCase().match(/[\p{L}][\p{L}\p{N}_-]{2,}/gu) ?? []).filter((w) => !STOP.has(w));
  const results = [];
  for (const e of index.entries) {
    let score = 0;
    const title = e.title.toLowerCase();
    for (const t of qTerms) {
      const pos = e.terms.indexOf(t);
      if (pos >= 0) score += 3 + (e.terms.length - pos) / e.terms.length;
      if (title.includes(t)) score += 4;
      if (e.id.toLowerCase().includes(t) || e.path.toLowerCase().includes(t)) score += 2;
    }
    if (score > 0) results.push({ id: e.id, path: e.path, title: e.title, kind: e.kind, bytes: e.bytes, score: Math.round(score * 100) / 100, summary: e.summary });
  }
  results.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
  return { ok: true, query, results: results.slice(0, limit) };
}

export function get(root, indexFile, id, { lines } = {}) {
  const index = readJson(join(root, indexFile));
  const e = index?.entries.find((x) => x.id === id);
  if (!e) return { ok: false, error: `unknown id: ${id}` };
  let full;
  try {
    full = safeJoin(root, e.path);
    if (!/^\.project[\\/]|^docs[\\/]|\.md$/i.test(e.path)) throw new Error("outside knowledge scope");
  } catch { return { ok: false, error: `refusing index entry ${id}: path is outside the project knowledge scope` }; }
  if (!isFile(full)) return { ok: false, error: `missing file for ${id}: ${e.path} (index is stale; run verify)` };
  let text = readText(full);
  if (lines) { const [a, b] = lines.split("-").map(Number); text = text.split(/\r?\n/).slice(a - 1, b).join("\n"); }
  return { ok: true, id, path: e.path, text };
}
