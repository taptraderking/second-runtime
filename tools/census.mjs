#!/usr/bin/env node
// Census: run every site of the public "Agentic Websites" list through Second
// Runtime's loader, validator and portability analysis, the way a browser on
// another site would read them, and write site/data/census.json.
//
//   node tools/census.mjs [--list <file or URL>] [--out site/data/census.json] [--limit N]
//
// It only GETs public files that these sites publish for other sites to read
// (agent-manifest.json, the network file, links.json). It sends no cookies and
// runs none of their agents. Node 22+.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { analyze } from "../site/js/portability.js";
import { SecondRuntime, VERSION, PROFILE, resolveArtifactUrl } from "../site/runtime/second-runtime.js";
import { runProbe } from "../site/js/probe.js";

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name, fallback) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : fallback; };
const LIST_URL = "https://raw.githubusercontent.com/cognizant-ai-labs/agentic-web/main/docs/agentic_websites.md";
const localList = resolve(here, "../_upstream/agentic-web/docs/agentic_websites.md");
const listSource = flag("--list", existsSync(localList) ? localList : LIST_URL);
const outFile = resolve(flag("--out", resolve(here, "../site/data/census.json")));
const limit = Number(flag("--limit", "0")) || 0;
const CALLER = "https://caller.example"; // a made-up calling site, to read the CORS answer a browser would get
const TIMEOUT = 20000;

/** GET a public file as a browser on another site would: no cookies, an Origin header, and CORS decides. */
async function get(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT);
  try {
    const response = await fetch(url, { headers: { Origin: CALLER, Accept: "application/json, text/plain, */*", "User-Agent": "second-runtime-census/0.1 (+open agentic web portability check)" }, redirect: "follow", signal: controller.signal });
    const allow = response.headers.get("access-control-allow-origin") || "";
    const text = await response.text();
    return { ok: response.ok, status: response.status, cors: allow === "*" || allow === CALLER, text, finalUrl: response.url, redirected: response.redirected && new URL(response.url).origin !== new URL(url).origin };
  } catch (error) {
    return { ok: false, status: 0, cors: false, text: "", error: controller.signal.aborted ? "timed out" : (error.cause && error.cause.code) || error.message };
  } finally {
    clearTimeout(timer);
  }
}

function parseList(markdown) {
  const rows = [];
  for (const line of markdown.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const cells = line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
    if (cells.length < 5 || !/^https?:\/\//i.test(cells[0])) continue;
    const link = /\((https?:\/\/[^)\s]+)\)/.exec(cells[cells.length - 1]);
    rows.push({ site: cells[0], name: cells[1], team: cells[cells.length - 2].replace(/[`@]/g, ""), agentUrl: link ? link[1] : "" });
  }
  return rows;
}

/**
 * Run the network once on Second Runtime with the scripted probe model. The runtime reads
 * the files already fetched above from memory, so this contacts no one.
 */
async function probe(base, entry, manifestText, networkText, linksText, fileUrl) {
  const home = "https://census.invalid";
  const files = new Map([
    [`${home}/agent-manifest.json`, JSON.stringify({ networks: [{ name: "census", front_man: "census", hocon: "./census.network.json" }], peer_policy: { mode: "closed" } })],
    [`${home}/census.network.json`, JSON.stringify({ tools: [{ name: "census", function: { description: "census" }, instructions: "census" }] })],
    [`${base}/agent-manifest.json`, manifestText],
    [fileUrl, networkText],
  ]);
  if (linksText) files.set(`${base}/links.json`, linksText);
  const fetchImpl = async (url) => (files.has(String(url)) ? new Response(files.get(String(url)), { status: 200 }) : new Response("not found", { status: 404 }));
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); } };
  try {
    const runtime = await SecondRuntime.create({ siteBase: home, fetchImpl, storage });
    const run = await runProbe(runtime, `${base}/${entry.name}`);
    return { completed: run.completed, agents: run.agents_started.length, model_requests: run.model_requests, unavailable: run.tools_unavailable.length, error: run.error };
  } catch (error) {
    return { completed: false, agents: 0, model_requests: 0, unavailable: 0, error: error.message };
  }
}

const folderOf = (url) => new URL("./", url).href.replace(/\/+$/, "");

async function checkSite(row) {
  const result = { name: row.name, site: row.site, network_url: "", verdict: "unreachable", reason: "", agents: 0, actions: 0, peers: 0, mcps: 0, flags: [] };
  const bases = [];
  const push = (base) => { if (base && !bases.includes(base)) bases.push(base); };
  try { if (row.agentUrl) push(folderOf(row.agentUrl)); } catch { /* bad link */ }
  try { push(row.site.endsWith("/") ? row.site.replace(/\/+$/, "") : folderOf(row.site)); push(row.site.replace(/\/+$/, "")); } catch { /* bad link */ }
  let manifest = null;
  let manifestText = "";
  let linksText = "";
  let base = "";
  let lastProblem = "No agent-manifest.json found next to the listed addresses";
  for (const candidate of bases) {
    const file = await get(`${candidate}/agent-manifest.json`);
    if (!file.ok) { lastProblem = file.status ? `agent-manifest.json answered ${file.status}` : `the host did not answer (${file.error})`; continue; }
    let parsed;
    try { parsed = JSON.parse(file.text); } catch { lastProblem = "agent-manifest.json is not JSON"; continue; }
    if (!parsed || !Array.isArray(parsed.networks)) { lastProblem = "agent-manifest.json has no networks list"; continue; }
    if (!file.cors) { result.verdict = "blocked"; result.reason = "agent-manifest.json is served without a CORS header, so another site's browser cannot read it"; result.flags.push("no-cors"); return result; }
    manifest = parsed;
    manifestText = file.text;
    base = candidate;
    break;
  }
  if (!manifest) { result.reason = lastProblem; return result; }
  const entries = manifest.networks.filter((n) => n && typeof n === "object");
  let entry = entries.find((n) => typeof n.hocon === "string" && row.agentUrl && resolveArtifactUrl(base, n.hocon) === row.agentUrl) || entries[0] || null;
  result.network_url = entry && entry.name ? `${base}/${entry.name}` : base;
  let text = null;
  let fileError = "";
  let fileUrl = "";
  if (entry && typeof entry.hocon === "string" && entry.hocon) {
    fileUrl = resolveArtifactUrl(base, entry.hocon);
    const file = await get(fileUrl);
    if (!file.ok) fileError = file.status ? `The network file answered ${file.status}.` : `The network file's host did not answer (${file.error}).`;
    else if (!file.cors) { fileError = "The network file is served without a CORS header, so another site's browser cannot read it."; result.flags.push("no-cors"); } else text = file.text;
  }
  let links = {};
  if (entry && text !== null) {
    const file = await get(`${base}/links.json`);
    if (file.ok) { try { const parsed = JSON.parse(file.text); links = (parsed && parsed.networks && parsed.networks[entry.name]) || {}; linksText = file.text; } catch { /* ignore */ } }
  }
  const report = analyze({ manifest, entry, text, base, fileUrl, fileError, links });
  result.verdict = report.verdict;
  result.agents = report.counts.agents;
  result.actions = report.counts.actions;
  result.peers = report.counts.peers + report.counts.links;
  result.mcps = report.counts.mcps;
  const main = report.findings.find((f) => f.level === "block") || report.findings.find((f) => f.level === "loss");
  result.reason = main ? main.title : "";
  result.findings = report.findings.filter((f) => f.level === "block" || f.level === "loss").map((f) => f.id.replace(/\.[^.]*$/, (tail) => (/^\.(description|name|broad)/.test(tail) ? tail : tail)));
  result.features = report.features;
  if (report.features.cruse) result.flags.push("cruse");
  if (report.counts.coded) result.flags.push("coded-tools");
  if (report.counts.toolbox) result.flags.push("toolbox");
  if (entries.length > 1) result.flags.push(`${entries.length}-networks`);
  // Does the site ship the reference runtime? The challenge's skill copies it to <site>/runtime/, so its
  // kernel.js at that address is a sure sign. A site that keeps a runtime elsewhere is not counted: a lower bound.
  const kernel = await get(`${base}/runtime/kernel.js`);
  result.reference_runtime = kernel.ok && /find_front_man|validate_network|AgentNetwork/.test(kernel.text);
  if (report.verdict !== "blocked" && text !== null) result.probe = await probe(base, entry, manifestText, text, linksText, fileUrl);
  return result;
}

async function pool(items, size, worker) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      out[index] = await worker(items[index], index);
      if ((index + 1) % 25 === 0) console.error(`  ${index + 1} / ${items.length}`);
    }
  }));
  return out;
}

const markdown = /^https?:/i.test(listSource) ? (await get(listSource)).text : await readFile(listSource, "utf8");
let rows = parseList(markdown);
// One row per site address; the list repeats a few.
rows = rows.filter((row, index) => rows.findIndex((r) => r.site === row.site) === index);
if (limit) rows = rows.slice(0, limit);
console.error(`Checking ${rows.length} listed sites…`);
const sites = await pool(rows, 8, checkSite);

const count = (test) => sites.filter(test).length;
const loaded = sites.filter((s) => s.verdict !== "unreachable");
const validated = loaded.filter((s) => s.features && s.features.router);
const findingCounts = {};
for (const site of sites) for (const id of new Set(site.findings || [])) findingCounts[id] = (findingCounts[id] || 0) + 1;
const census = {
  generated: new Date().toISOString(),
  source: { list: "https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md", rows: rows.length },
  runtime: { name: "Second Runtime", version: VERSION, profile: PROFILE },
  method: "Each listed site's agent-manifest.json, network file and links.json were fetched once with an Origin header from another site, as a browser would, and run through Second Runtime's validator and portability analysis. Each network that passed validation was then run once on Second Runtime with a scripted probe model (every agent calls each of its tools once, then answers), from the files already fetched: no model was called and no other site was contacted. A site that did not answer on the day is counted as unreachable, not as failing.",
  totals: {
    listed: sites.length,
    reachable: loaded.length,
    runs: count((s) => s.verdict === "runs"),
    partial: count((s) => s.verdict === "partial"),
    blocked: count((s) => s.verdict === "blocked"),
    probe_completed: count((s) => s.probe && s.probe.completed),
    probe_failed: count((s) => s.probe && !s.probe.completed),
    unreachable: count((s) => s.verdict === "unreachable"),
  },
  shape: {
    analysed: validated.length,
    agents_total: validated.reduce((n, s) => n + s.agents, 0),
    single_agent: validated.filter((s) => s.agents === 1).length,
    with_page_actions: validated.filter((s) => s.actions > 0).length,
    with_partners: validated.filter((s) => s.peers > 0).length,
    with_mcp: validated.filter((s) => s.mcps > 0).length,
    with_cruse: validated.filter((s) => s.features.cruse).length,
    with_private_rules: validated.filter((s) => s.features.private_rules > 0).length,
    with_link_slots: validated.filter((s) => s.features.link_slots > 0).length,
    with_commondefs: validated.filter((s) => s.features.commondefs).length,
    with_coded_tools: sites.filter((s) => s.flags.includes("coded-tools")).length,
    with_toolbox_tools: sites.filter((s) => s.flags.includes("toolbox")).length,
    ships_reference_runtime: sites.filter((s) => s.reference_runtime).length,
    router: validated.reduce((map, s) => { map[s.features.router] = (map[s.features.router] || 0) + 1; return map; }, {}),
    router_hosts: validated.reduce((map, s) => { if (s.features.router_host) map[s.features.router_host] = (map[s.features.router_host] || 0) + 1; return map; }, {}),
    median_instruction_chars: (() => { const sizes = validated.map((s) => s.features.instruction_chars || 0).sort((a, b) => a - b); return sizes.length ? sizes[Math.floor(sizes.length / 2)] : 0; })(),
  },
  findings: Object.fromEntries(Object.entries(findingCounts).sort((a, b) => b[1] - a[1])),
  sites: sites.map(({ features, findings, ...rest }) => ({ ...rest, findings: findings || [] })),
};
await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, `${JSON.stringify(census, null, 1)}\n`);
console.error(`Wrote ${outFile}`);
console.log(JSON.stringify({ totals: census.totals, shape: census.shape, findings: census.findings }, null, 2));
