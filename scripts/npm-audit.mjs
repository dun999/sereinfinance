#!/usr/bin/env node
// Fails on any production npm advisory that is not in npm-audit-allowlist.json with a reason, and on
// allowlist entries that no longer match, so the list cannot go stale.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const allow = JSON.parse(readFileSync(new URL("./npm-audit-allowlist.json", import.meta.url), "utf8"));
let raw;
try {
  raw = execFileSync("npm", ["audit", "--omit=dev", "--json"], { encoding: "utf8", maxBuffer: 64 << 20 });
} catch (e) {
  raw = e.stdout; // npm audit exits non-zero when it finds anything
}
const found = new Map();
for (const v of Object.values(JSON.parse(raw).vulnerabilities ?? {}))
  for (const via of v.via)
    if (typeof via === "object") found.set(via.url.split("/").pop(), `${via.severity} ${via.name}: ${via.title}`);

const unexpected = [...found].filter(([id]) => !allow[id]);
const stale = Object.keys(allow).filter((id) => !found.has(id));
for (const [id, what] of unexpected) console.error(`new advisory ${id} (${what})`);
for (const id of stale) console.error(`allowlisted ${id} no longer reported: remove it`);
console.log(`${found.size} advisories, ${found.size - unexpected.length} allowlisted with a reason`);
process.exit(unexpected.length || stale.length ? 1 : 0);
