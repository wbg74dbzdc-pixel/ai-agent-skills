// Minimal YAML-lite frontmatter: `---` / `key: value` / `---`. Same shape Continuity Hub's data contract uses.
export function parseFrontmatter(raw) {
  const text = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text, hasFrontmatter: false };
  const data = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_.-]+):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (kv) data[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
  }
  return { data, body: m[2], hasFrontmatter: true };
}

export function renderFrontmatter(data) {
  const lines = Object.entries(data).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => `${k}: ${String(v).replace(/\r?\n/g, " ")}`);
  return `---\n${lines.join("\n")}\n---\n`;
}
