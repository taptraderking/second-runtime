// The Second Runtime lab page.
//
// Two runtimes run here, both instances of runtime/second-runtime.js:
//   assistant  runs this site's own published network (lab_guide and two
//              specialists) and is what the chat talks to;
//   lab        loads other sites' networks for inspection, the probe and
//              "ask its agents", so a check can run while the assistant works.
// The page's own functions are registered as site actions below, each marked
// read, write or irreversible, and the agents can only reach the page through them.

import { SecondRuntime, VERSION, PROFILE } from "../runtime/second-runtime.js";
import { mountAssistant, renderMarkdown } from "../runtime/second-runtime-ui.js";
import { createDemoModel } from "./demo-model.js";
import { analyze, toMarkdown, SPEC_LINKS } from "./portability.js";
import { runProbe } from "./probe.js";

const $ = (selector, root = document) => root.querySelector(selector);
const RECENT_KEY = "second-runtime:recent";
const state = { found: null, report: null, url: "", census: null, spec: null, busy: false, assistant: null, lab: null, ui: null };

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === false || value === null || value === undefined) continue;
    if (key === "class") el.className = value;
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, "");
    else el.setAttribute(key, String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return el;
}
/** Append or replace children, skipping null and false and flattening lists (DOM methods would print them as text). */
const kids = (list) => list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false);
const put = (parent, ...list) => parent.append(...kids(list));
const fill = (parent, ...list) => parent.replaceChildren(...kids(list));
const svg = (tag, attrs = {}, ...children) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  for (const child of children.flat(Infinity)) if (child) el.append(child.nodeType ? child : document.createTextNode(String(child)));
  return el;
};
const number = (n) => Number(n).toLocaleString("en");
/** A bar segment. Its width is set through the CSSOM, which the page's Content Security Policy allows. */
const barFill = (width) => { const el = document.createElement("span"); el.style.width = `${width}%`; return el; };
const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const sampleUrl = () => new URL("examples/corner-tea/corner_tea", new URL("./", location.href)).href;
const getJson = async (path) => { const response = await fetch(path); if (!response.ok) throw new Error(`${path} answered ${response.status}`); return response.json(); };

/* ------------------------------------------------------------------ */
/* Checking a site                                                     */
/* ------------------------------------------------------------------ */

const VERDICT_CLASS = { runs: "ok", partial: "warn", blocked: "bad" };
const LEVEL_WORD = { block: "Blocks", loss: "Loss", note: "Note", good: "Good" };

function setLabStatus(text, kind = "") {
  const status = $("#lab-status");
  status.textContent = text;
  status.className = `lab-status ${kind}`;
}

function recent() {
  try { const list = JSON.parse(localStorage.getItem(RECENT_KEY) || "[]"); return Array.isArray(list) ? list : []; } catch { return []; }
}
function remember(entry) {
  const list = [entry, ...recent().filter((item) => item.url !== entry.url)].slice(0, 6);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* storage may be off */ }
  renderRecent();
}
function renderRecent() {
  const box = $("#recent");
  const list = recent();
  fill(box);
  box.hidden = !list.length;
  if (!list.length) return;
  put(box, h("span", { class: "label" }, "Your recent checks"), list.map((item) => h("button", { type: "button", class: `chip ${VERDICT_CLASS[item.verdict] || ""}`, onclick: () => checkSite(item.url) }, item.name)));
}

/** Load a site's public agent files (after the visitor agrees) and show its portability report. */
async function checkSite(input) {
  if (state.busy) return { ok: false, reason: "Another check is still running." };
  const address = String(input || "").trim();
  if (!address) { setLabStatus("Enter the address of an agentic website, or try the sample.", "bad"); return { ok: false, reason: "No address was given." }; }
  state.busy = true;
  $("#check-button").disabled = true;
  setLabStatus("Waiting for your answer before contacting the site…");
  try {
    const found = await state.lab.inspect(/^(sample|corner tea)$/i.test(address) ? sampleUrl() : address);
    setLabStatus("Reading its published files…");
    const report = analyze(found);
    state.found = found;
    state.report = report;
    state.url = found.url || found.base;
    state.probe = null;
    // The visitor filled the named link: the assistant's agents may now ask this network. [spec §3.3]
    state.assistant.bindLink("site_under_test", report.verdict !== "blocked" && found.url ? found.url : null);
    renderReport();
    remember({ url: state.url, name: report.name || new URL(found.base).host, verdict: report.verdict });
    setLabStatus(`Checked ${report.name || found.base}.`, "ok");
    $("#site-url").value = state.url;
    $("#report").scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "start" });
    return { ok: true, report };
  } catch (error) {
    const declined = error.code === "CONSENT_DECLINED";
    setLabStatus(declined ? "You declined, so the site was not contacted." : `Could not check it: ${error.message}`, declined ? "" : "bad");
    return { ok: false, reason: declined ? "The visitor declined, so the site was not contacted." : error.message };
  } finally {
    state.busy = false;
    $("#check-button").disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* The report                                                          */
/* ------------------------------------------------------------------ */

const KIND_WORD = { front: "front agent", agent: "agent", action: "page action", remote: "partner network", link: "named link", mcp: "MCP server", coded: "coded tool", toolbox: "toolbox tool", missing: "unresolved" };

function renderGraph(graph) {
  const agents = graph.nodes.filter((n) => n.kind === "front" || n.kind === "agent").sort((a, b) => (a.kind === "front" ? -1 : b.kind === "front" ? 1 : 0));
  const tools = graph.nodes.filter((n) => n.kind !== "front" && n.kind !== "agent");
  if (!agents.length) return h("p", { class: "muted" }, "No agent graph could be read from this file.");
  const rowH = 38;
  const width = 640;
  const left = { x: 46, w: 200 };
  const right = { x: 380, w: 250 };
  const height = Math.max(agents.length, tools.length, 1) * rowH + 16;
  const place = new Map();
  agents.forEach((n, i) => place.set(n.id, { x: left.x, y: 8 + i * rowH + (Math.max(tools.length - agents.length, 0) * rowH) / 2, w: left.w }));
  tools.forEach((n, i) => place.set(n.id, { x: right.x, y: 8 + i * rowH + (Math.max(agents.length - tools.length, 0) * rowH) / 2, w: right.w }));
  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `Agent graph: ${agents.length} agents and ${tools.length} tools or partners`, class: "graph" });
  for (const edge of graph.edges) {
    const a = place.get(edge.from);
    const b = place.get(edge.to);
    if (!a || !b) continue;
    const ay = a.y + 14;
    const by = b.y + 14;
    if (b.x === a.x) {
      // agent to agent: an arc on the left of the column
      const bend = 26 + Math.abs(by - ay) / 8;
      root.append(svg("path", { d: `M ${a.x} ${ay} C ${a.x - bend} ${ay}, ${b.x - bend} ${by}, ${b.x} ${by}`, class: "edge edge-agent" }));
    } else {
      const ax = a.x + a.w;
      root.append(svg("path", { d: `M ${ax} ${ay} C ${ax + 60} ${ay}, ${b.x - 60} ${by}, ${b.x} ${by}`, class: `edge edge-${graph.nodes.find((n) => n.id === edge.to).kind}` }));
    }
  }
  for (const node of [...agents, ...tools]) {
    const p = place.get(node.id);
    const label = node.label.length > 30 ? `${node.label.slice(0, 29)}…` : node.label;
    root.append(svg("g", { class: `node node-${node.kind}`, transform: `translate(${p.x} ${p.y})` },
      svg("title", {}, `${node.label} (${KIND_WORD[node.kind] || node.kind})`),
      svg("rect", { width: p.w, height: 28, rx: 7 }),
      svg("text", { x: 10, y: 18 }, label)));
  }
  const kinds = [...new Set(graph.nodes.map((n) => n.kind))];
  return h("figure", { class: "graph-figure" }, root, h("figcaption", {}, kinds.map((kind) => h("span", { class: `key key-${kind}` }, KIND_WORD[kind] || kind))));
}

function renderReport() {
  const report = state.report;
  const found = state.found;
  const box = $("#report");
  box.hidden = false;
  const tone = VERDICT_CLASS[report.verdict];
  const facts = [["Front agent", report.front || "—"], ["Agents", report.counts.agents], ["Page actions", report.counts.actions], ["Partner networks", report.counts.peers + report.counts.links], ["MCP servers", report.counts.mcps], ["Networks on this site", found.networks.length]];
  const serious = report.findings.filter((f) => f.level === "block" || f.level === "loss");
  const others = report.findings.filter((f) => f.level !== "block" && f.level !== "loss");
  const finding = (f) => h("li", { class: `finding ${f.level}`, id: `finding-${f.id.replace(/[^a-z0-9]+/gi, "-")}` },
    h("span", { class: `tag ${f.level}` }, LEVEL_WORD[f.level]),
    h("div", {},
      h("h4", {}, f.title),
      h("p", {}, f.detail),
      f.fix ? h("p", { class: "fix" }, h("strong", {}, "What to do: "), f.fix) : null,
      f.spec ? h("p", { class: "rule" }, SPEC_LINKS[f.spec] ? h("a", { href: SPEC_LINKS[f.spec], target: "_blank", rel: "noopener noreferrer" }, `Spec ${f.spec}`) : `Spec ${f.spec}`, h("code", {}, f.id)) : null));
  const canRun = report.verdict !== "blocked" && Boolean(found.url);
  const probeBox = h("div", { class: "probe", id: "probe-result", "aria-live": "polite" });
  const askAnswer = h("div", { class: "ask-answer", id: "ask-answer", "aria-live": "polite" });
  const askInput = h("input", { type: "text", id: "ask-input", placeholder: "What can you do for a visitor?", "aria-label": "Question for this site's agents", autocomplete: "off" });
  const askForm = h("form", { class: "ask", onsubmit: (event) => { event.preventDefault(); askNetwork(askInput.value || askInput.placeholder, askAnswer); } },
    h("label", { for: "ask-input" }, "Ask its agents here, on your own model"), h("div", { class: "row" }, askInput, h("button", { type: "submit", class: "btn" }, "Ask")));
  fill(box, 
    h("div", { class: `verdict ${tone}` },
      h("div", {},
        h("p", { class: "eyebrow" }, "Portability report"),
        h("h2", { id: "report-title", tabindex: "-1" }, report.name || "No network"),
        h("p", { class: "addr" }, state.url)),
      h("div", { class: "stamp" }, h("strong", {}, report.label), h("span", {}, report.line))),
    h("dl", { class: "facts" }, facts.map(([k, v]) => h("div", {}, h("dt", {}, k), h("dd", {}, String(v))))),
    report.graph.nodes.length ? h("div", { class: "panel" }, h("h3", {}, "What the network is made of"), renderGraph(report.graph)) : null,
    h("div", { class: "panel" },
      h("h3", {}, serious.length ? `What changes on a second runtime (${serious.length})` : "Nothing is lost on a second runtime"),
      serious.length ? h("ul", { class: "findings" }, serious.map(finding)) : h("p", { class: "muted" }, "It loads, validates and keeps every capability it declares that can leave its own page."),
      others.length ? h("h3", { class: "minor" }, "Also noted") : null,
      others.length ? h("ul", { class: "findings" }, others.map(finding)) : null),
    h("div", { class: "panel" },
      h("h3", {}, "Run it here"),
      canRun ? h("p", { class: "muted" }, "The probe runs the published graph once on Second Runtime with a scripted model: every agent starts, hands off to each agent it may call, and answers. It needs no key, reads nothing but the files already fetched, and calls no tool server.") : h("p", { class: "muted" }, "A network that has to be refused cannot be run."),
      h("div", { class: "row" },
        h("button", { type: "button", class: "btn", id: "probe-button", disabled: !canRun, onclick: () => probeNetwork() }, "Run the probe"),
        h("button", { type: "button", class: "btn quiet", onclick: (event) => copyReport(event.currentTarget) }, "Copy report as Markdown")),
      probeBox,
      canRun ? askForm : null,
      canRun ? askAnswer : null),
    h("p", { class: "muted small" }, `Files read: ${found.base}/agent-manifest.json`, found.fileUrl ? ` and ${found.fileUrl}` : "", ". Nothing of yours was sent to this site."));
}

async function copyReport(button) {
  const text = toMarkdown(state.report, state.url);
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = "Copied";
  } catch {
    const area = h("textarea", { class: "copy-fallback", readonly: true, "aria-label": "Report as Markdown" }, text);
    button.after(area);
    area.select();
    button.textContent = "Select and copy below";
  }
  setTimeout(() => { button.textContent = "Copy report as Markdown"; }, 2500);
}

/** Run the loaded network once with the scripted probe model. */
async function probeNetwork() {
  if (!state.report || state.report.verdict === "blocked" || !state.found.url) return { ok: false, reason: "Load a site that passes validation first." };
  if (state.lab.busy) return { ok: false, reason: "The lab is still running something." };
  const box = $("#probe-result");
  const button = $("#probe-button");
  if (button) button.disabled = true;
  if (box) fill(box, h("p", { class: "muted" }, "Running…"));
  const steps = [];
  const off = state.lab.on((event) => {
    if (event.type === "agent" && event.phase === "start") steps.push(`${"· ".repeat(event.depth)}agent ${event.agent} started`);
    else if (event.type === "tool" && event.phase === "result") steps.push(`    ${event.name} (${event.kind}) → ${event.status}`);
    else if (event.type === "note" && event.code === "UNAVAILABLE_CAPABILITY") steps.push(`    not available here: ${(event.items || []).map((i) => i.name).join(", ")}`);
  });
  let result;
  try {
    result = await runProbe(state.lab, state.found.url);
  } catch (error) {
    result = { network: state.report.name, completed: false, error: error.message, agents_started: [], tools_unavailable: [], contacts_declined: 0, model_requests: 0, tools_called: 0 };
  } finally {
    off();
    if (button) button.disabled = false;
  }
  state.probe = result;
  if (box) {
    fill(box, 
      h("p", { class: result.completed ? "probe-ok" : "probe-bad" }, result.completed ? `Completed: ${result.agents_started.length} agent${result.agents_started.length === 1 ? "" : "s"} ran in ${result.model_requests} scripted model request${result.model_requests === 1 ? "" : "s"}.` : `Stopped: ${result.error}`),
      h("ul", { class: "probe-facts" },
        h("li", {}, h("strong", {}, "Agents that started and answered: "), result.agents_started.join(", ") || "none"),
        result.tools_unavailable.length ? h("li", {}, h("strong", {}, "Not used here (page actions of its own site, or tool servers the probe does not call): "), result.tools_unavailable.join(", ")) : null,
        result.contacts_declined ? h("li", {}, h("strong", {}, "Calls to other sites the probe refused: "), String(result.contacts_declined)) : null),
      h("details", {}, h("summary", {}, "Every step"), h("pre", {}, steps.join("\n") || "(no steps)")));
  }
  return { ok: true, result };
}

/** Ask the loaded network's front agent a question on the visitor's own model. */
async function askNetwork(text, box) {
  state.lab.setRouter(null);
  if (state.lab.router().describe().kind !== "live") {
    fill(box, h("p", { class: "muted" }, "This needs a real model: a scripted one cannot speak for another site's agents. Paste an API key in the assistant's model row, then ask again. The key goes only to your provider, never to this site."));
    state.ui.element.querySelector("[data-agent-check='key']").focus();
    return;
  }
  if (state.lab.busy) return;
  fill(box, h("p", { class: "muted" }, "Its agents are running here…"));
  const result = await state.lab.runPeer(state.found.url, String(text));
  if (result.ok) fill(box, h("p", { class: "eyebrow" }, `${state.report.front} answered`), h("div", { class: "answer" }, renderMarkdown(result.text)));
  else fill(box, h("p", { class: "probe-bad" }, `Could not finish: ${result.error.message}`));
}

/* ------------------------------------------------------------------ */
/* Census, spec map, runtime facts                                     */
/* ------------------------------------------------------------------ */

function renderCensus() {
  const c = state.census;
  const box = $("#census-body");
  if (!c) { fill(box, h("p", { class: "muted" }, "The census file could not be loaded.")); return; }
  const date = new Date(c.generated).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const ran = c.totals.probe_completed;
  fill($("#census-lede"), 
    `On ${date} the challenge's public list named ${number(c.totals.listed)} agentic websites. Each one's published files were read from another origin, the way a partner site's browser reads them, checked by Second Runtime's validator, and then run once on it with a scripted model. `,
    h("strong", {}, `${number(ran)} of the ${number(c.totals.reachable)} that answered ran to the end, as published.`));
  for (const el of document.querySelectorAll("[data-census]")) {
    const key = el.getAttribute("data-census");
    const values = { ran, listed: c.totals.listed, reachable: c.totals.reachable, blocked: c.totals.blocked, unreachable: c.totals.unreachable, refcount: c.shape.ships_reference_runtime, date };
    if (key in values) el.textContent = typeof values[key] === "number" ? number(values[key]) : values[key];
  }
  const bars = [
    ["ship the reference runtime's files", c.shape.ships_reference_runtime, "Found at <site>/runtime/ on the sites that answered. A lower bound: a runtime kept elsewhere is not counted.", c.totals.reachable],
    ["have page actions (website_*)", c.shape.with_page_actions, "Fine at home; another site's runtime cannot reach them."],
    ["call a partner network", c.shape.with_partners, "After a consent card, the partner's agents run in the caller's browser."],
    ["tell agents to use CRUSE widgets", c.shape.with_cruse, "An extension outside the minimum profile. Second Runtime shows them as text."],
    ["are a single agent", c.shape.single_agent, "The spec's own interoperability list asks for two."],
    ["state private-context rules", c.shape.with_private_rules, "Fields named in allow rules, as the spec requires."],
    ["use an MCP server", c.shape.with_mcp, "The spec's baseline for tools; the browser needs CORS on the server."],
    ["rely on a runtime's built-in toolbox", c.shape.with_toolbox_tools, "The tool exists in one runtime only."],
    ["ship publisher code (coded tools)", c.shape.with_coded_tools, "Optional in the spec; no listed site needs it."],
  ];
  const total = c.shape.analysed;
  // What did not carry over, counted from the data so the text is always true to it.
  const tally = (list, key) => { const map = new Map(); for (const s of list) map.set(key(s), (map.get(key(s)) || 0) + 1); return [...map.entries()].sort((x, y) => y[1] - x[1]); };
  const sentence = (pairs) => pairs.map(([reason, n]) => `${reason} (${n})`).join("; ");
  const refused = tally(c.sites.filter((s) => s.verdict === "blocked"), (s) => s.reason);
  const lossy = tally(c.sites.filter((s) => s.verdict === "partial"), (s) => s.reason);
  const silent = tally(c.sites.filter((s) => s.verdict === "unreachable"), (s) => s.reason);
  const carried = [
    h("li", {}, h("strong", {}, `${c.totals.blocked} refused. `), refused.length ? `${sentence(refused)}. These are invalid for any runtime, and the official check fails them too.` : "None."),
    h("li", {}, h("strong", {}, `${c.totals.partial} ran with a loss. `), lossy.length ? `${sentence(lossy)}.` : "None."),
    h("li", {}, h("strong", {}, `${c.totals.unreachable} did not answer. `), silent.length ? `${sentence(silent)}. They are not counted as failing.` : "None."),
  ];
  const rows = (filter, query) => c.sites.filter((s) => (!filter || s.verdict === filter) && (!query || `${s.name} ${s.site} ${s.reason}`.toLowerCase().includes(query)));
  const verdictWord = { runs: "Runs", partial: "Runs, with a loss", blocked: "Refused", unreachable: "No answer" };
  const tbody = h("tbody");
  const count = h("p", { class: "muted small", "aria-live": "polite" });
  const more = h("button", { type: "button", class: "btn quiet" }, "Show all");
  let expanded = false;
  const search = h("input", { type: "search", id: "census-search", placeholder: "Filter by name or address", "aria-label": "Filter the list of sites", autocomplete: "off" });
  const select = h("select", { id: "census-filter", "aria-label": "Show sites by result" },
    h("option", { value: "" }, "Every result"), h("option", { value: "runs" }, "Runs"), h("option", { value: "partial" }, "Runs, with a loss"), h("option", { value: "blocked" }, "Refused"), h("option", { value: "unreachable" }, "No answer"));
  const draw = () => {
    const list = rows(select.value, search.value.trim().toLowerCase());
    const shown = expanded || select.value || search.value ? list : list.slice(0, 8);
    fill(tbody, ...shown.map((s) => h("tr", {},
      h("th", { scope: "row" }, h("a", { href: s.site, target: "_blank", rel: "noopener noreferrer" }, s.name)),
      h("td", {}, h("span", { class: `tag ${VERDICT_CLASS[s.verdict] || "muted"}` }, verdictWord[s.verdict])),
      h("td", { class: "num" }, s.agents || "—"),
      h("td", {}, s.reason || (s.probe && s.probe.unavailable ? `${s.probe.unavailable} page-bound tool${s.probe.unavailable === 1 ? "" : "s"} not available off its page` : "—")),
      h("td", { class: "nowrap" }, s.network_url && s.verdict !== "unreachable" ? h("button", { type: "button", class: "link", onclick: () => { $("#site-url").value = s.network_url; checkSite(s.network_url); } }, "Check live") : ""))));
    count.textContent = `${shown.length} of ${list.length} shown`;
    more.hidden = Boolean(select.value || search.value) || list.length <= 8;
    more.textContent = expanded ? "Show fewer" : `Show all ${list.length}`;
  };
  more.addEventListener("click", () => { expanded = !expanded; draw(); });
  search.addEventListener("input", draw);
  select.addEventListener("change", draw);
  fill(box, 
    h("h3", {}, `What the ${number(total)} networks are made of`),
    h("ul", { class: "bars" }, bars.map(([label, value, hint, whole = total]) => h("li", {},
      h("div", { class: "bar-label" }, h("strong", {}, `${number(value)}`), ` ${label}`, h("span", { class: "muted" }, ` · ${percent(value, whole)}%`)),
      h("div", { class: "bar", role: "presentation" }, barFill(Math.max(percent(value, whole), value ? 1 : 0))),
      h("p", { class: "muted small" }, hint)))),
    h("h3", {}, "What did not carry over"),
    h("ul", { class: "plain" }, carried),
    h("h3", {}, "Every site"),
    h("div", { class: "row filters" }, search, select),
    h("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Census results" }, h("table", { class: "census" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Site"), h("th", { scope: "col" }, "On Second Runtime"), h("th", { scope: "col", class: "num" }, "Agents"), h("th", { scope: "col" }, "Note"), h("th", { scope: "col" }, h("span", { class: "sr-only" }, "Check")))),
      tbody)),
    h("div", { class: "row" }, more, count),
    h("p", { class: "muted small" }, c.method, " Reproduce it with ", h("code", {}, "node tools/census.mjs"), ". A result here says how a network's published files behave on this runtime; it is not the challenge's conformance check and it does not judge the site."));
  draw();
}

function renderSpecMap() {
  const box = $("#spec-body");
  const spec = state.spec;
  if (!spec) { fill(box, h("p", { class: "muted" }, "The spec digest could not be loaded.")); return; }
  const tbody = h("tbody");
  let all = false;
  const more = h("button", { type: "button", class: "btn quiet" });
  const draw = () => {
    const list = all ? spec.passages : spec.passages.filter((p) => p.test).slice(0, 8);
    fill(tbody, ...list.map((p) => h("tr", {},
      h("th", { scope: "row" }, h("a", { href: `${spec.url}#${p.anchor}`, target: "_blank", rel: "noopener noreferrer" }, p.section)),
      h("td", {}, h("strong", {}, p.title), h("q", {}, p.quote)),
      h("td", {}, p.code ? h("code", {}, p.code) : "—"),
      h("td", {}, p.test || "—"))));
    more.textContent = all ? "Show fewer" : `Show all ${spec.passages.length} rules`;
  };
  more.addEventListener("click", () => { all = !all; draw(); });
  fill(box, 
    h("div", { class: "table-wrap", tabindex: "0", role: "region", "aria-label": "Specification rules and where they are implemented" }, h("table", { class: "specmap" },
      h("thead", {}, h("tr", {}, h("th", { scope: "col" }, "Spec"), h("th", { scope: "col" }, "Rule, word for word"), h("th", { scope: "col" }, "In the runtime"), h("th", { scope: "col" }, "Test that holds it"))),
      tbody)),
    h("div", { class: "row" }, more));
  draw();
}

async function renderRuntimeFacts() {
  try {
    const text = await (await fetch("runtime/second-runtime.js")).text();
    const lines = text.split("\n").length;
    const kb = Math.round(new Blob([text]).size / 1024);
    for (const el of document.querySelectorAll("[data-runtime='lines']")) el.textContent = number(lines);
    for (const el of document.querySelectorAll("[data-runtime='kb']")) el.textContent = `${kb} KB`;
  } catch { /* the static fallback text stays */ }
  for (const el of document.querySelectorAll("[data-runtime='version']")) el.textContent = VERSION;
  for (const el of document.querySelectorAll("[data-runtime='profile']")) el.textContent = PROFILE;
  const network = new URL("second_runtime_lab", new URL("./", location.href)).href;
  for (const el of document.querySelectorAll("[data-network-url]")) el.textContent = network;
}

/* ------------------------------------------------------------------ */
/* Site actions: the only way the agents reach this page               */
/* ------------------------------------------------------------------ */

const FINDING_RULE = [[/^manifest\.|^network\.read|^front\.order|^peers\.policy/, "files"], [/^network\.parse/, "json"], [/^network\.unresolved/, "data-only"], [/^network\.unsupported/, "declarative"], [/^network\.|^agents\./, "validate"], [/^tools\.toolbox|^actions\./, "fail-closed-capability"], [/^ui\.cruse/, "cruse"], [/^peers\.(loopback|http)/, "https"], [/^tools\.mcp/, "mcp"], [/^peers\./, "peer-url"], [/^private\./, "private-named"], [/^instructions\./, "public"]];

function searchSpec(query) {
  const words = String(query || "").toLowerCase().match(/[a-z0-9_.§]{3,}/g) || [];
  const scored = (state.spec ? state.spec.passages : []).map((p) => {
    const hay = `${p.title} ${p.plain} ${p.quote}`.toLowerCase();
    let score = 0;
    for (const word of words) {
      if (p.section.replace("§", "") === word.replace("§", "")) score += 6;
      if (p.keywords.some((k) => k === word)) score += 4;
      else if (p.keywords.some((k) => k.includes(word) || word.includes(k))) score += 2;
      if (hay.includes(word)) score += 1;
    }
    for (const k of p.keywords) if (k.includes(" ") && String(query).toLowerCase().includes(k)) score += 5;
    return { p, score };
  }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
  const best = scored.length ? scored[0].score : 0;
  // Keep only passages about as relevant as the best one, so an answer is not padded.
  return scored.filter((item) => item.score >= best * 0.6).slice(0, 3).map(({ p }) => ({ section: p.section, title: p.title, quote: p.quote, plain: p.plain, url: `${state.spec.url}#${p.anchor}` }));
}

function siteActions() {
  const none = { type: "object", properties: {}, additionalProperties: false };
  return [
    { name: "get_lab_state", effect: "read", parameters: none,
      description: "Reads what this page shows now: the site loaded in the lab and its verdict, which model is in use, the headline numbers of the census, and the address of the bundled sample site.",
      handler: () => ({
        loaded: state.report ? { url: state.url, network: state.report.name, verdict: state.report.label, blocking_findings: state.report.findings.filter((f) => f.level === "block").length, losses: state.report.findings.filter((f) => f.level === "loss").length, probe_run: Boolean(state.probe) } : null,
        model: state.assistant.router().describe().kind === "live" ? `live: ${state.assistant.router().describe().name}` : "scripted demo model (no key)",
        census: state.census ? { date: state.census.generated.slice(0, 10), listed: state.census.totals.listed, ran_on_second_runtime: state.census.totals.probe_completed, refused: state.census.totals.blocked, no_answer: state.census.totals.unreachable } : null,
        sample_site: sampleUrl(),
        runtime: { name: "Second Runtime", version: VERSION, profile: PROFILE },
      }) },
    { name: "check_site", effect: "write",
      description: "Loads an agentic website's public files into the lab and shows its portability report on the page. The browser asks the visitor before the other site is contacted. Give the site's https address, a network URL, or the word sample for the bundled Corner Tea site.",
      parameters: { type: "object", properties: { url: { type: "string", minLength: 3, maxLength: 500, description: "https address of the site or network, or 'sample'." } }, required: ["url"], additionalProperties: false },
      summarize: (args) => `check ${args.url}`,
      timeoutMs: 90000,
      handler: async (args) => {
        const done = await checkSite(args.url);
        if (!done.ok) return { ok: false, reason: done.reason };
        const r = done.report;
        return { url: state.url, network: r.name, front: r.front, verdict: r.label, summary: r.line, agents: r.counts.agents, page_actions: r.counts.actions, partners: r.counts.peers + r.counts.links, mcp_servers: r.counts.mcps, findings: r.findings.map((f) => ({ id: f.id, level: f.level, title: f.title })) };
      } },
    { name: "run_probe", effect: "write", parameters: none, timeoutMs: 90000,
      description: "Runs the loaded network once on Second Runtime with a scripted model and no AI key, and shows the result on the page. It contacts no site other than the loaded one.",
      summarize: () => "run the portability probe",
      handler: async () => {
        const done = await probeNetwork();
        return done.ok ? done.result : { ok: false, reason: done.reason };
      } },
    { name: "get_report", effect: "read", parameters: none,
      description: "Reads the full portability report of the loaded site: verdict, counts and every finding with its detail, spec section and fix.",
      handler: () => (state.report ? { url: state.url, network: state.report.name, front: state.report.front, verdict: state.report.label, summary: state.report.line, counts: state.report.counts, findings: state.report.findings } : { ok: false, reason: "No site is loaded in the lab." }) },
    { name: "explain_finding", effect: "read",
      description: "Gives one finding of the loaded report with the specification sentence behind it.",
      parameters: { type: "object", properties: { id: { type: "string", minLength: 2, maxLength: 80, description: "The finding's id, such as tools.toolbox." } }, required: ["id"], additionalProperties: false },
      handler: (args) => {
        if (!state.report) return { ok: false, reason: "No site is loaded in the lab." };
        const finding = state.report.findings.find((f) => f.id === args.id) || state.report.findings.find((f) => f.id.startsWith(args.id) || args.id.startsWith(f.id));
        if (!finding) return { ok: false, reason: `The report has no finding '${args.id}'. Its findings are: ${state.report.findings.map((f) => f.id).join(", ")}.` };
        const mapping = FINDING_RULE.find(([pattern]) => pattern.test(finding.id));
        const passage = mapping && state.spec ? state.spec.passages.find((p) => p.id === mapping[1]) : null;
        return { ...finding, rule: passage ? { section: passage.section, title: passage.title, quote: passage.quote, url: `${state.spec.url}#${passage.anchor}` } : null };
      } },
    { name: "get_census", effect: "read",
      description: "Reads the census of the challenge's public list of agentic websites: how many ran on Second Runtime, what they are made of, and up to eight sites matching a result or a search word.",
      parameters: { type: "object", properties: { result: { type: "string", enum: ["runs", "partial", "blocked", "unreachable"], description: "Only sites with this result." }, search: { type: "string", maxLength: 80, description: "A word in the site's name or address." } }, additionalProperties: false },
      handler: (args) => {
        const c = state.census;
        if (!c) return { ok: false, reason: "The census file could not be loaded." };
        const query = String(args.search || "").toLowerCase();
        const matches = args.result || query ? c.sites.filter((s) => (!args.result || s.verdict === args.result) && (!query || `${s.name} ${s.site}`.toLowerCase().includes(query))).slice(0, 8).map((s) => ({ name: s.name, site: s.site, result: s.verdict, note: s.reason, agents: s.agents })) : [];
        return { date: c.generated.slice(0, 10), source: c.source.list, totals: c.totals, shape: { analysed: c.shape.analysed, single_agent: c.shape.single_agent, with_page_actions: c.shape.with_page_actions, with_partners: c.shape.with_partners, with_mcp: c.shape.with_mcp, with_cruse: c.shape.with_cruse, with_private_rules: c.shape.with_private_rules, with_toolbox_tools: c.shape.with_toolbox_tools, with_coded_tools: c.shape.with_coded_tools }, matches, method: c.method };
      } },
    { name: "search_spec", effect: "read",
      description: "Searches this page's digest of the specification (MVP Profile 0.3) and returns up to three passages, each with its section, an exact quote, a plain-language line and a link.",
      parameters: { type: "object", properties: { query: { type: "string", minLength: 2, maxLength: 300, description: "The question or key words." } }, required: ["query"], additionalProperties: false },
      handler: (args) => ({ passages: searchSpec(args.query), url: state.spec ? state.spec.url : "" }) },
    { name: "show_section", effect: "write",
      description: "Scrolls the page to one of its parts.",
      parameters: { type: "object", properties: { section: { type: "string", enum: ["lab", "report", "census", "use", "spec"], description: "The part of the page to show." } }, required: ["section"], additionalProperties: false },
      summarize: (args) => `scroll to the ${args.section} section`,
      handler: (args) => {
        const target = document.getElementById(args.section === "lab" ? "top" : args.section);
        if (!target || target.hidden) return { ok: false, reason: args.section === "report" ? "There is no report yet. Check a site first." : "That part of the page is not shown." };
        target.scrollIntoView({ behavior: calm() ? "auto" : "smooth", block: "start" });
        target.classList.add("flash");
        setTimeout(() => target.classList.remove("flash"), 1600);
        return { shown: args.section };
      } },
    { name: "forget_everything", effect: "irreversible", parameters: none,
      description: "Erases everything this page saved in the visitor's browser: the API key and model settings, the pinned partner networks, the list of recent checks and this conversation's memory.",
      summarize: () => "erase everything this page saved in this browser",
      handler: () => {
        state.assistant.deleteProfile();
        state.assistant.clearPins();
        state.lab.clearPins();
        state.lab.setRouter(null);
        state.assistant.resetConversation();
        try { localStorage.removeItem(RECENT_KEY); } catch { /* nothing stored */ }
        renderRecent();
        return { erased: ["your saved API key and model settings", "the pinned partner networks", "the list of recent checks", "this conversation's memory"] };
      } },
  ];
}

/* ------------------------------------------------------------------ */
/* Start                                                               */
/* ------------------------------------------------------------------ */

async function start() {
  renderRecent();
  $("#check-form").addEventListener("submit", (event) => { event.preventDefault(); checkSite($("#site-url").value); });
  $("#try-sample").addEventListener("click", () => { $("#site-url").value = sampleUrl(); checkSite(sampleUrl()); });
  renderRuntimeFacts();
  Promise.allSettled([getJson("data/census.json"), getJson("data/spec.json")]).then(([census, spec]) => {
    state.census = census.status === "fulfilled" ? census.value : null;
    state.spec = spec.status === "fulfilled" ? spec.value : null;
    renderCensus();
    renderSpecMap();
    if (state.census) {
      const picks = ["The Open Agentic Web Challenge", "Agent Atlas", "Overlap"].map((name) => state.census.sites.find((s) => s.name === name && s.verdict !== "unreachable")).filter(Boolean);
      put($("#examples"), picks.map((s) => h("button", { type: "button", class: "chip", onclick: () => { $("#site-url").value = s.network_url; checkSite(s.network_url); } }, s.name)));
    }
  });

  const mount = $("#assistant");
  try {
    state.assistant = await SecondRuntime.create({ demoRouter: createDemoModel(), actions: siteActions() });
    state.ui = mountAssistant(mount, state.assistant, {
      title: "Ask the lab",
      placeholder: "Check a site, ask why, or ask what the spec says…",
      greeting: "I'm the lab's guide. Give me the address of an agentic website and I'll check whether its agents run on a second runtime, or ask me what the spec says about something.\n\nNo key is needed: until you add one, a scripted demo model drives the same agents and tools.",
      suggestions: ["Check the sample site", "Explain the report", "What does the spec say about consent?", "How many listed sites run here?"],
      labels: { confirm: { forget_everything: { title: "Erase everything this page saved?", body: "Your saved API key and model settings, the pinned partner networks, the list of recent checks and this conversation's memory will be deleted from this browser. This cannot be undone.", yes: "Erase everything", no: "Keep it" } } },
    });
    state.lab = await SecondRuntime.create({ demoRouter: createDemoModel(), host: state.assistant.host });
    document.documentElement.classList.add("ready");
  } catch (error) {
    const local = location.protocol === "file:";
    fill(mount, h("div", { class: "boot-error", role: "alert" },
      h("h2", {}, "The assistant could not start"),
      h("p", {}, local ? "This page was opened as a file. The runtime loads agent-manifest.json with fetch, which needs a web server." : error.message),
      h("p", {}, "Serve the folder, for example with ", h("code", {}, "node tools/serve.mjs site"), ", and open the address it prints.")));
    $("#check-button").disabled = true;
    setLabStatus("The lab needs the runtime, which could not start.", "bad");
  }
}

start();
