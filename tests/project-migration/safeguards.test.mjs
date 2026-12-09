// Regression corpus: 30 synthetic instruction files with independently hand-labelled safeguard lines (review #2).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { docs } from "./safeguard-corpus.mjs";
import { safeguardUnits } from "../../skills/project-migration/scripts/lib/safeguards.mjs";

const profile = JSON.parse(readFileSync(new URL("../../skills/project-migration/profiles/file-first-v1.json", import.meta.url), "utf8"));

function measure() {
  let total = 0; const missed = [];
  for (const d of docs) {
    const text = d.lines.map((l) => l.t ?? l).join(d.eol) + d.eol;
    const have = new Set(safeguardUnits(text, profile).lines.map((l) => l.trim()));
    for (const l of d.lines.filter((x) => x.s)) { total++; if (!have.has(l.t.trim())) missed.push(`${d.name}: ${l.t}`); }
  }
  return { total, missed };
}
test("hand-labelled corpus: no labelled safeguard line is dropped", () => {
  const { total, missed } = measure();
  assert.ok(total >= 100);
  assert.deepEqual(missed, []);
});
test("unclosed fence and unclosed comment do not hide later safeguards", () => {
  const t = "# A\n\n```\nopen fence\n\n- Never push to main\n";
  assert.ok(safeguardUnits(t, profile).lines.some((l) => /Never push/.test(l)));
  const c = "# A\n\n<!-- start\n\nNever delete backups\n";
  assert.ok(safeguardUnits(c, profile).lines.some((l) => /Never delete/.test(l)));
});
test("@import lines are retained", () => {
  assert.ok(safeguardUnits("# A\n\n@docs/rules.md\n", profile).lines.includes("@docs/rules.md"));
});
