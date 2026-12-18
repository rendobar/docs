#!/usr/bin/env node
/**
 * API route check for the docs.
 *
 * Finds every API call the pages name, in two shapes:
 *   - curl commands in code blocks: `curl ... https://api.rendobar.com/jobs/...`
 *     (method from -X/--request, else POST when the command sends a body, else GET)
 *   - inline code such as `GET /jobs/{id}` or `POST /uploads/{id}/complete`
 * and checks each method + path against the published OpenAPI spec.
 *
 * Without --strict it only prints what it finds and exits 0. CI runs it with
 * --strict against the live spec, so a page naming a route the API does not
 * serve fails the check.
 *
 * Usage: node scripts/check-api-snippets.mjs [spec.json] [--strict]
 * Without a spec path it fetches https://api.rendobar.com/openapi.json, and
 * skips with exit 0 when that fetch fails. The live spec is production, so a
 * page about a route that is not deployed yet fails until the deploy.
 */

import { readFileSync, readdirSync } from "fs";
import { join, relative, dirname } from "path";
import { fileURLToPath } from "url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const strict = args.includes("--strict");
const specPath = args.find((a) => !a.startsWith("--"));

async function liveSpec() {
  try {
    const r = await fetch("https://api.rendobar.com/openapi.json");
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } catch (error) {
    // An API outage must not block every docs PR; the next run checks again.
    console.log(`Skipped: could not fetch the live spec (${error.message}).`);
    process.exit(0);
  }
}

const spec = specPath ? JSON.parse(readFileSync(specPath, "utf8")) : await liveSpec();

const METHODS = ["get", "post", "put", "patch", "delete"];
const routes = Object.entries(spec.paths).map(([path, ops]) => ({
  segments: path.split("/").filter(Boolean),
  methods: METHODS.filter((m) => m in ops).map((m) => m.toUpperCase()),
  path,
}));

/** Spec routes whose shape matches a docs path; a `{param}` segment matches any segment. */
function matching(path) {
  const segs = path.split("/").filter(Boolean);
  return routes.filter(
    (r) => r.segments.length === segs.length && r.segments.every((s, i) => s === segs[i] || (s.startsWith("{") && s.endsWith("}"))),
  );
}

function mdxFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name.startsWith(".") || e.name === "node_modules") return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? mdxFiles(p) : e.name.endsWith(".mdx") ? [p] : [];
  });
}

const cleanPath = (p) => p.split(/[?#]/)[0].replace(/\/+$/, "") || "/";
const lineOf = (text, index) => text.slice(0, index).split("\n").length;

const calls = [];
for (const file of mdxFiles(ROOT)) {
  const text = readFileSync(file, "utf8");
  const rel = relative(ROOT, file).replaceAll("\\", "/");

  // curl commands, with backslash line continuations joined.
  for (const block of text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)) {
    const body = block[1].replace(/\\\r?\n/g, " ");
    for (const cmd of body.matchAll(/\bcurl\b[^\n]*/g)) {
      const url = cmd[0].match(/https:\/\/api(?:-staging)?\.rendobar\.com(\/[^\s"'\\)]*)/);
      if (!url) continue;
      const explicit = cmd[0].match(/(?:-X|--request)\s+["']?([A-Z]+)/);
      const sendsBody = /\s(?:-d|--data(?:-raw|-binary)?|-F|--form|--json|-T|--upload-file)\b/.test(cmd[0]);
      const method = explicit ? explicit[1] : sendsBody ? "POST" : "GET";
      calls.push({ where: `${rel}:${lineOf(text, block.index)}`, method, path: cleanPath(url[1]), kind: "curl" });
    }
  }

  // Inline code naming a route, e.g. `GET /jobs/{id}`.
  for (const m of text.matchAll(/`(GET|POST|PUT|PATCH|DELETE) (\/[A-Za-z0-9_{}\-./:$<>]*)[^`]*`/g)) {
    calls.push({ where: `${rel}:${lineOf(text, m.index)}`, method: m[1], path: cleanPath(m[2]), kind: "inline" });
  }
}

const findings = [];
for (const call of calls) {
  const found = matching(call.path);
  if (found.length === 0) findings.push(`${call.where} ${call.method} ${call.path}: no such route (${call.kind})`);
  else if (!found.some((r) => r.methods.includes(call.method)))
    findings.push(`${call.where} ${call.method} ${call.path}: route ${found[0].path} takes ${found.flatMap((r) => r.methods).join(", ")} (${call.kind})`);
}

console.log(`${calls.length} API calls checked against ${routes.length} routes; ${findings.length} findings.`);
for (const f of findings) console.log(`  ${f}`);
process.exitCode = strict && findings.length ? 1 : 0;
