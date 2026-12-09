// Explicit safeguard markers and the independent reconciliation pass.
import test from "node:test";
import assert from "node:assert/strict";
import { claudeHome, ordinaryProject, put, tmp } from "./fixtures.mjs";
import { authorize, migrate, read, has } from "./helpers.mjs";
import { markerIds, reconcile } from "../../skills/project-migration/scripts/lib/reconcile.mjs";
import { safeguardUnits } from "../../skills/project-migration/scripts/lib/safeguards.mjs";

test("marked blocks and single marked units are retained verbatim even with no rule-like wording", () => {
  const t = ["# Notes", "", "<!-- pm:safeguard id=OBL-REL-001 -->", "Blue is the colour of release branches.", "", "Second paragraph inside the block.", "<!-- /pm:safeguard -->", "", "## Overview", "", "Plain prose about weather.", "", "<!-- pm:safeguard id=OBL-REL-002 -->", "Releases go out on Tuesdays.", "", "## History", "", "Unrelated trailing prose."].join("\n");
  const kept = safeguardUnits(t, {}).lines.join("\n");
  assert.match(kept, /Blue is the colour/); assert.match(kept, /Second paragraph inside/); assert.match(kept, /Releases go out on Tuesdays/);
  assert.doesNotMatch(kept, /weather|Unrelated trailing/);
  assert.deepEqual(markerIds(t), ["OBL-REL-001", "OBL-REL-002"]);
});

test("reconcile classifies by its own rules, independent of the extractor", () => {
  const r = reconcile(["# T", "Production credentials are off-limits.", "- Only the release manager may tag a build.", "Prefer small commits.", "The sky is blue.", "Nunca borres la rama principal.", "> Do not edit generated files."].join("\n"));
  assert.equal(r.strong.length, 4); assert.ok(r.weak.some((l) => /small commits/.test(l))); assert.ok(![...r.strong, ...r.weak].some((l) => /sky/.test(l)));
});

test("a migration keeps marked content in the instruction file and the verifier checks the original independently", () => {
  const root = tmp("mark-"); const home = claudeHome();
  put(root, "CLAUDE.md", ["# Proj", "", "## Overview", "A small tool.", "", "<!-- pm:safeguard id=OBL-X-001 -->", "Blue is the colour of release branches.", "<!-- /pm:safeguard -->", "", "## Rules", "- Never push to main.", ""].join("\n"));
  put(root, "src/a.js", "1\n");
  authorize(home, root);
  const r = migrate(home, root); assert.equal(r.code, 0, r.out + r.err);
  const instr = [has(root, "CLAUDE.md") ? read(root, "CLAUDE.md") : "", has(root, "AGENTS.md") ? read(root, "AGENTS.md") : ""].join("\n");
  assert.match(instr, /Blue is the colour of release branches/); assert.match(instr, /Never push to main/);
  const c = r.json.report.checks.find((x) => x.name === "original-obligations-retained"); assert.equal(c.status, "PASS", c.detail);
});
