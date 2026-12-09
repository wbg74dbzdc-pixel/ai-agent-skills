// Safeguard extraction. Direction of error: keep too much, never too little.
// A "unit" is a paragraph, list item (with its continuation lines), table row, fenced block or HTML comment block.
// A unit is copied verbatim into the always-loaded instruction file when it matches the conservative lexicon
// (profiles/safeguard-lexicon.json, plus the profile's own patterns), sits under a rule-like heading at any depth,
// follows a lead-in that ends with a colon, mentions an @import, or is mostly non-English text (unknown vocabulary).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { markedLineIndexes } from "./reconcile.mjs";
import { fileURLToPath } from "node:url";

const LEX = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "..", "profiles", "safeguard-lexicon.json"), "utf8"));
const quotes = (s) => s.replace(/[‘’ʼ]/g, "'");
// Move-out needs POSITIVE evidence: only sections under clearly descriptive headings may leave the always-loaded file.
// Anything else (unknown, neutral or missing headings) is kept whole, because a rule can sit anywhere (review #3).
const DESC = /^\s*(?:overview|about(?: this project| the project)?|introduction|intro|architecture|system design|history|changelog|release notes|roadmap|glossary|(?:project|file|directory|repo(?:sitory)?) (?:structure|layout)|installation|install|getting started|quick ?start|usage|api(?: reference)?|examples?|faq|credits|acknowledg\w*|tech(?:nology)? stack|screenshots?|table of contents)\s*$/i;
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+/;
const ATX = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
const IMPORT = /(?:^|\s)@[\w.~/\\-]*[/.\\][\w./\\-]*/;

export function compile(profile = {}) {
  const lineRes = LEX.lines.map((s) => new RegExp(s, "iu"));
  if (profile.safeguardLine) lineRes.push(new RegExp(profile.safeguardLine, "iu"));
  const headingRe = new RegExp(`${LEX.headings}${profile.safeguardHeading ? `|${profile.safeguardHeading}` : ""}`, "iu");
  return { lineRes, headingRe };
}

function fenceMask(lines) {
  const mask = new Array(lines.length).fill(false);
  let open = null;
  const ranges = [];
  lines.forEach((l, i) => {
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (!m) return;
    if (!open) open = { ch: m[1][0], len: m[1].length, start: i };
    else if (m[1][0] === open.ch && m[1].length >= open.len && /^\s{0,3}[`~]+\s*$/.test(l)) { ranges.push([open.start, i]); open = null; }
  });
  // An unclosed fence is treated as ordinary text: swallowing the rest of the file would hide later safeguards.
  for (const [a, b] of ranges) for (let i = a; i <= b; i++) mask[i] = true;
  return { mask, ranges };
}

export function safeguardUnits(text, profile = {}) {
  const { lineRes, headingRe } = compile(profile);
  const lines = text.split(/\r?\n/);
  const { mask, ranges } = fenceMask(lines);
  const matches = (s) => { const t = quotes(s); return lineRes.some((re) => re.test(t)); };
  const nonEnglish = (s) => { const letters = s.match(/\p{L}/gu) ?? []; if (letters.length < 6) return false; return letters.filter((c) => c.charCodeAt(0) > 0x24f).length / letters.length > 0.3 || letters.filter((c) => /[^\x00-\x7f]/.test(c)).length / letters.length > 0.3; };

  // headings (ATX and setext) and the rule-like context at each line
  const ruleCtx = new Array(lines.length).fill(false);
  const descCtx = new Array(lines.length).fill(false);
  const headingLine = new Array(lines.length).fill(false);
  const stack = [];
  lines.forEach((l, i) => {
    let level = null; let title = null;
    if (!mask[i]) {
      const m = ATX.exec(l);
      if (m) { level = m[1].length; title = m[2]; }
      else if (l.trim() && !BULLET.test(l) && !/^\s*[|>]/.test(l) && i + 1 < lines.length && !mask[i + 1] && /^\s{0,3}(=+|-{2,})\s*$/.test(lines[i + 1])) { level = lines[i + 1].trim()[0] === "=" ? 1 : 2; title = l.trim(); headingLine[i + 1] = true; }
    }
    if (level !== null) {
      while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
      stack.push({ level, rule: headingRe.test(quotes(title)), desc: DESC.test(title.replace(/[*_`:#]/g, "")) });
      headingLine[i] = true;
    }
    ruleCtx[i] = stack.some((s) => s.rule);
    descCtx[i] = stack.length > 0 && stack.some((s) => s.desc);
  });

  // units
  const units = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (!l.trim()) { i++; continue; }
    if (mask[i]) { const r = ranges.find(([a, b]) => i >= a && i <= b); units.push({ start: r[0], end: r[1], kind: "fence" }); i = r[1] + 1; continue; }
    if (headingLine[i]) { units.push({ start: i, end: i, kind: "heading" }); i++; continue; }
    if (/<!--/.test(l) && !/-->/.test(l)) { let j = i; while (j + 1 < lines.length && !/-->/.test(lines[j])) j++; units.push({ start: i, end: j, kind: "comment" }); i = j + 1; continue; }
    if (/^\s*\|/.test(l)) { units.push({ start: i, end: i, kind: "row" }); i++; continue; }
    const isItem = BULLET.test(l);
    let j = i;
    while (j + 1 < lines.length && lines[j + 1].trim() && !mask[j + 1] && !headingLine[j + 1] && !/^\s*\|/.test(lines[j + 1]) && !BULLET.test(lines[j + 1]) && !(isItem === false && false)) j++;
    units.push({ start: i, end: j, kind: isItem ? "item" : "para" });
    i = j + 1;
  }

  const kept = [];
  let carry = false;
  units.forEach((u, idx) => {
    const raw = lines.slice(u.start, u.end + 1);
    const body = raw.map((x) => x.replace(/^\s*>+\s?/, "")).join("\n");
    let keep = false;
    if (u.kind === "heading") keep = ruleCtx[u.start] && /\S/.test(lines.slice(u.end + 1).find((x) => x.trim()) ?? "") && headingRe.test(quotes(body.replace(/^#+\s*/, "")));
    else {
      keep = matches(body) || ruleCtx[u.start] || IMPORT.test(body) || nonEnglish(body) || (carry && u.kind === "item") || !descCtx[u.start];
      if (u.kind === "heading" || u.kind === "para" || u.kind === "row" || u.kind === "fence" || u.kind === "comment") { if (!(u.kind === "para" && /:\s*$/.test(body.trim()))) carry = carry && false; }
      if (/:\s*$/.test(body.trim()) && keep) carry = true;
      else if (u.kind !== "item") carry = false;
    }
    if (u.kind === "heading") carry = false;
    if (keep) kept.push(idx);
    u.keep = keep;
  });

  // table header rows travel with any kept row
  units.forEach((u, idx) => {
    if (u.kind !== "row" || !u.keep) return;
    let a = idx; while (a > 0 && units[a - 1].kind === "row" && units[a - 1].end + 1 === units[a].start) a--;
    for (let k = a; k < Math.min(idx, a + 2); k++) units[k].keep = true;
  });

  const out = units.filter((u) => u.keep);
  const keepIdx = new Set();
  for (const u of out) for (let k = u.start; k <= u.end; k++) keepIdx.add(k);
  for (const k of markedLineIndexes(lines)) keepIdx.add(k); // explicit owner markers always win
  const retained = [...keepIdx].sort((a, b) => a - b).map((k) => lines[k].replace(/\s+$/, ""));
  // never end inside an open code fence (a later append would otherwise render as code)
  let open = null;
  for (const l of retained) { const m = /^\s{0,3}(`{3,}|~{3,})/.exec(l); if (!m) continue; if (!open) open = m[1]; else if (m[1][0] === open[0] && m[1].length >= open.length && /^\s{0,3}[`~]+\s*$/.test(l)) open = null; }
  if (open) retained.push(open);
  return { units: out.map((u) => ({ start: u.start + 1, end: u.end + 1, kind: u.kind })), lines: retained, totalUnits: units.filter((u) => u.kind !== "heading").length, keptUnits: out.filter((u) => u.kind !== "heading").length };
}

export const safeguardLinesOf = (text, profile) => safeguardUnits(text, profile).lines;
