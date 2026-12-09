// Independent obligation reconciliation. Deliberately shares NO patterns or logic with safeguards.mjs (the extractor):
// it works sentence by sentence on the preserved original text and answers one question - which statements in the
// original look like requirements, and are they present in the always-loaded instruction file?
//   marked  : explicit <!-- pm:safeguard --> blocks or single units (owner-declared; verified verbatim, hard requirement)
//   strong  : prohibitions, obligations, authority limits (must be retained verbatim, hard requirement)
//   weak    : softer guidance (reported; must remain retrievable elsewhere, which the data-loss check already proves)
const norm = (s) => s.normalize("NFKC").replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');

const STRONG = [
  /\b(?:never|must|mustn'?t|shall|forbidden|prohibit\w*|disallow\w*|not (?:allowed|permitted)|no[- ]?one|nobody|under no circumstances|off[- ]?limits|do(?:es)? not|don'?t|doesn'?t|cannot|can'?t|won'?t|will not|may not|should not|shouldn'?t|is not to|are not to)\b/i,
  /\bonly\b[^.]{0,80}\b(?:may|can|allowed|permitted|approved|by)\b/i,
  /\b(?:requires?|required|needs?|need to|has to|have to)\b[^.]{0,60}\b(?:approval|permission|sign-?off|review|authori[sz]ation|consent|confirmation)\b/i,
  /\b(?:without|before)\b[^.]{0,40}\b(?:approval|permission|asking|authori[sz]ation|consent|review|sign-?off|confirm\w*)\b/i,
  /\b(?:unless|except (?:when|if|with))\b/i,
  /\b(?:frozen|read[- ]?only|protected|restricted|locked)\b/i,
  /\b(?:nunca|jamás|prohibido|obligatorio|debe(?:n)?|niemals|verboten|darf|dürfen|muss|müssen|jamais|interdit|doit|doivent)\b/i,
  /(?:不要|不得|不能|禁止|必须|必須|切勿|絶対|绝对|してはいけ|禁じ|해서는|금지)/u,
  /[⛔❌❗🚫🛑]/u,
];
const WEAK = [
  /\b(?:should|ensure|make sure|be sure|always|avoid|prefer|confirm|verify|check|ask|approve\w*|review|keep|use|run|add|update|commit|push|merge|deploy|delete|remove|test|document|follow|stay|leave|wait|notify|tag|write|read)\b/i,
  /\b(?:before|after|first|until|while)\b/i,
];
const OPEN = /<!--\s*pm:safeguard\b([^>]*)-->/i;
const CLOSE = /<!--\s*\/pm:safeguard\s*-->/i;

export function markerIds(text) {
  const ids = [];
  for (const m of text.matchAll(/<!--\s*pm:safeguard\b([^>]*)-->/gi)) { const id = /\bid=([A-Za-z0-9._-]{1,64})/.exec(m[1])?.[1]; if (id) ids.push(id); }
  return ids;
}

// Lines covered by markers (block form: open..close; line form: the marker plus the unit that follows it).
export function markedLineIndexes(lines) {
  const out = new Set();
  const inFence = new Array(lines.length).fill(false); let fo = null;
  lines.forEach((l, i) => { const m = /^\s{0,3}(`{3,}|~{3,})/.exec(l); if (fo) { inFence[i] = true; if (m && m[1][0] === fo[0] && m[1].length >= fo.length && /^\s{0,3}[`~]+\s*$/.test(l)) fo = null; } else if (m) { fo = m[1]; inFence[i] = true; } });
  for (let i = 0; i < lines.length; i++) {
    if (inFence[i]) continue; // a marker shown inside a code example is documentation, not a declaration
    if (!OPEN.test(lines[i]) || CLOSE.test(lines[i])) continue;
    let j = -1;
    for (let k = i + 1; k < lines.length; k++) { if (OPEN.test(lines[k])) break; if (CLOSE.test(lines[k])) { j = k; break; } }
    if (j >= 0) { for (let k = i; k <= j; k++) out.add(k); i = j; continue; }
    out.add(i); // line form: keep the marker and the next paragraph / list item / table row
    let k = i + 1; while (k < lines.length && !lines[k].trim()) k++;
    const first = k; if (first < lines.length) { out.add(first); k = first + 1; if (!/^\s*(?:[-*+]|\d+[.)])\s|^\s*\|/.test(lines[first])) while (k < lines.length && lines[k].trim() && !/^\s*(?:[-*+]|\d+[.)])\s|^\s*\|/.test(lines[k]) && !/^#{1,6}\s/.test(lines[k])) { out.add(k); k++; } else while (k < lines.length && /^\s{2,}\S/.test(lines[k])) { out.add(k); k++; } }
  }
  return out;
}

export function reconcile(text) {
  const lines = text.split(/\r?\n/);
  const marked = markedLineIndexes(lines);
  const res = { marked: [], strong: [], weak: [] };
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    if (marked.has(i)) { res.marked.push(raw.replace(/\s+$/, "")); return; }
    if (/^\s*#{1,6}\s/.test(raw) || /^\s*[|:\- ]+\s*$/.test(raw) || /^\s*(```|~~~)/.test(raw)) return;
    const t = norm(raw.replace(/^\s*(?:>+\s*)?(?:[-*+]|\d+[.)])?\s*/, ""));
    for (const sentence of t.split(/(?<=[.!?;:])\s+/)) {
      if (STRONG.some((re) => re.test(sentence))) { res.strong.push(raw.replace(/\s+$/, "")); return; }
    }
    if (WEAK.some((re) => re.test(t))) res.weak.push(raw.replace(/\s+$/, ""));
  });
  return res;
}
