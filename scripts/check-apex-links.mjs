#!/usr/bin/env node
// Every link from the docs to a rendobar.com page must point at the URL the page is served
// on, not at one that redirects. Two ways a link goes wrong, both found by a site crawl on
// 2026-12-06:
//
//   1. No trailing slash. rendobar.com serves /pricing/; /pricing answers 308.
//   2. A retired path. /vs/ moved to /alternatives/ and answers 301.
//
// Known, accepted exception: Mintlify strips the trailing slash from FOOTER links when it
// builds the site, even though docs.json writes them with the slash. Nothing in this repo
// can change that, so this check reads the source (where the slash must be), not the HTML.
//
// Run: node scripts/check-apex-links.mjs
import { readdir, readFile } from "node:fs/promises";
import { join, relative } from "node:path";

const ROOT = join(import.meta.dirname, "..");

/** Apex paths that moved, mapped to where they live now. Mirror apps/web/public/_redirects in rendobar/rendobar. */
export const RETIRED = { "/vs/": "/alternatives/" };

/** Returns a problem for an apex URL that redirects, or null when it is served as written. */
export function apexLinkProblem(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.host !== "rendobar.com" && u.host !== "www.rendobar.com") return null;
  if (u.host === "www.rendobar.com") return "uses www; rendobar.com redirects www to the bare domain";
  const path = u.pathname;
  if (path === "/" || path.startsWith("/docs")) return null; // the apex root, and Mintlify pages, are fine as written
  for (const [from, to] of Object.entries(RETIRED)) {
    if (path === from || path.startsWith(from)) return `${from} moved to ${to}`;
  }
  if (!path.endsWith("/") && !/\.[a-z0-9]+$/i.test(path)) return "missing the trailing slash (the page answers a redirect)";
  return null;
}

async function walk(dir) {
  const out = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await walk(full)));
    else if (/\.(mdx?|json)$/.test(entry.name)) out.push(full);
  }
  return out;
}

async function main() {
  const problems = [];
  for (const file of await walk(ROOT)) {
    const rel = relative(ROOT, file).split("\\").join("/");
    if (rel === "package.json" || rel === "renovate.json") continue;
    const lines = (await readFile(file, "utf8")).split("\n");
    lines.forEach((line, i) => {
      for (const m of line.matchAll(/https?:\/\/(?:www\.)?rendobar\.com[^\s)"'`<>\]]*/g)) {
        const url = m[0].replace(/[.,;:!?]+$/, ""); // a URL ending a sentence keeps the sentence's full stop out
        const problem = apexLinkProblem(url);
        if (problem) problems.push(`${rel}:${i + 1}: ${url}: ${problem}`);
      }
    });
  }
  if (problems.length) {
    console.error(`Apex links that redirect (${problems.length}):`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log("Apex links: every rendobar.com link points at the URL the page is served on.");
}

if (process.argv[1]?.endsWith("check-apex-links.mjs")) await main();
