// Portability analysis: what happens to a published agent network when a
// runtime other than its own loads it. Pure functions with no DOM, so the lab
// page and tools/census.mjs (Node) share the same code and give the same answer.

import { resolveNetwork, validateNetwork, classifyTool, actionNameOf, findFrontAgent, manifestAllowsPeer, originOf, peerOf } from "../runtime/second-runtime.js";

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const SPEC = "https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md";
const loopback = (url) => { try { return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(url).hostname); } catch { return false; } };

/** Section anchors of the spec, for "read the rule" links. */
export const SPEC_LINKS = {
  "§2": `${SPEC}#2-tenet-one-common-multi-agent-representation`,
  "§2.1": `${SPEC}#21-minimum-network-content`,
  "§2.2": `${SPEC}#22-portable-data-profile`,
  "§3.1": `${SPEC}#31-minimum-runtime-behavior`,
  "§3.2": `${SPEC}#32-protocol-for-loading-a-peer-agent-site`,
  "§3.3": `${SPEC}#33-minimum-public-files`,
  "§4": `${SPEC}#4-tenet-three-pluggable-inference`,
  "§5": `${SPEC}#5-cross-cutting-security-and-privacy-requirements`,
  "§7": `${SPEC}#7-extensions-and-community-opportunities`,
};

const VERDICTS = {
  runs: { label: "Portable", line: "It loads, validates and runs on Second Runtime as published." },
  partial: { label: "Portable, with losses", line: "It runs on Second Runtime, but part of what it describes only works on its own runtime or page." },
  blocked: { label: "Not portable yet", line: "A second runtime has to refuse it as published." },
};

/**
 * Analyse one published network.
 *
 * :param input: { manifest, entry, text, base, fileUrl, fileError, links } as SecondRuntime.inspect() returns them
 *               (entry is the manifest's networks[] item; text is the network file as served).
 * :return: { verdict, label, line, name, front, counts, features, findings, graph }.
 *          A finding is { id, level: "block" | "loss" | "note" | "good", title, detail, spec, fix }.
 */
export function analyze(input) {
  const findings = [];
  const add = (level, id, title, detail, spec = "", fix = "") => findings.push({ id, level, title, detail, spec, fix });
  const manifest = isObj(input.manifest) ? input.manifest : {};
  const entry = isObj(input.entry) ? input.entry : null;
  const report = { name: entry ? entry.name : null, front: null, base: input.base || "", fileUrl: input.fileUrl || "", counts: { agents: 0, actions: 0, peers: 0, links: 0, mcps: 0, coded: 0, toolbox: 0 }, features: {}, findings, graph: { nodes: [], edges: [] } };
  const finish = () => {
    const verdict = findings.some((f) => f.level === "block") ? "blocked" : findings.some((f) => f.level === "loss") ? "partial" : "runs";
    return { ...report, verdict, ...VERDICTS[verdict] };
  };

  /* ---- the manifest entry [§3.3] ---- */
  if (!entry) {
    add("block", "manifest.networks", "The manifest lists no network", "agent-manifest.json needs a networks list whose entries have name, front_man and hocon.", "§3.3", "Add a networks entry for your network.");
    return finish();
  }
  const missing = ["name", "front_man", "hocon"].filter((key) => typeof entry[key] !== "string" || !entry[key].trim());
  if (missing.length) add("block", "manifest.entry", `The manifest entry lacks ${missing.join(", ")}`, "A caller finds a network by its exact name, starts at front_man and fetches the file named in hocon.", "§3.3", "Give the entry all three fields as non-empty strings.");
  if (typeof entry.name === "string" && !/^[A-Za-z0-9_.-]+$/.test(entry.name)) add("loss", "manifest.name", "The network name has characters a URL changes", `'${entry.name}' is the last part of the network URL. Spaces, slashes and non-ASCII letters are rewritten by URLs, and runtimes compare the name differently.`, "§3.2", "Use only letters, digits, '-', '_' and '.' in the name.");

  /* ---- the network file [§2, §3.3] ---- */
  if (typeof input.text !== "string") {
    add("block", "network.read", "The network file could not be read from another site", input.fileError || "The address in hocon did not answer a cross-origin request.", "§3.3", "Serve the file with Access-Control-Allow-Origin: * at the address the manifest gives.");
    return finish();
  }
  let raw;
  try {
    raw = JSON.parse(input.text);
    if (!isObj(raw)) throw new Error("not an object");
  } catch {
    const html = /^\s*</.test(input.text);
    add("block", "network.parse", html ? "The address returns a web page, not a network file" : "The network file is not JSON", html ? "The host answered with HTML, usually a 404 page served with status 200." : "The spec's published form for browsers is the resolved JSON serialization. A runtime without a HOCON parser cannot read this file.", "§3.3", "Publish the resolved network as JSON at the address in hocon.");
    return finish();
  }
  let config;
  try { config = resolveNetwork(raw); } catch (error) {
    add("block", "network.parse", "The network file is not a network", error.message, "§2");
    return finish();
  }
  const links = isObj(input.links) ? input.links : {};
  const check = validateNetwork(config, { frontMan: entry.front_man, links });
  const inv = check.inventory;
  report.front = inv.front;
  report.counts = { agents: inv.agents.length, actions: inv.actions.length, peers: inv.peers.length, links: inv.links.length, mcps: inv.mcps.length, coded: inv.coded.length, toolbox: inv.toolbox.length };

  for (const error of check.errors) {
    const fixes = {
      MISSING_REFERENCE: "List only agents, tools, link slots and URLs the network defines. A partner is named by its full network URL or a name bound in links.json.",
      INVALID_FRONT_AGENT: "Set front_man in the manifest to an agent that has instructions.",
      DUPLICATE_AGENT: "Rename one of them.",
      UNRESOLVED_SUBSTITUTION: "Resolve includes and ${...} substitutions before publishing.",
      UNSUPPORTED_EXECUTABLE: "Offer the capability as a site action, an MCP server or a hosted service instead of code the caller must execute.",
    };
    const spec = error.code === "UNSUPPORTED_EXECUTABLE" ? "§2.2" : error.code === "UNRESOLVED_SUBSTITUTION" ? "§2" : "§3.1";
    add("block", `network.${error.code.toLowerCase()}`, error.code === "UNSUPPORTED_EXECUTABLE" ? "It needs publisher code that a minimal runtime will not run" : "A runtime must reject this network before any model call", error.message, spec, fixes[error.code] || "");
  }
  if (check.errors.length) { buildGraph(report, config, inv, links); return finish(); }

  /* ---- where two runtimes would behave differently ---- */
  const firstWithInstructions = findFrontAgent(config, null);
  if (firstWithInstructions && firstWithInstructions !== entry.front_man) {
    add("loss", "front.order", "Two runtimes start at different agents", `The manifest's front_man is '${entry.front_man}', but the first agent with instructions in the file is '${firstWithInstructions}'. The reference runtime starts at the first agent with instructions; a runtime that follows the manifest starts at '${entry.front_man}'.`, "§3.3", "Put the front agent first in the tools list.");
  }
  if (inv.toolbox.length) {
    add("loss", "tools.toolbox", inv.toolbox.length === 1 ? "A toolbox tool exists only in one runtime" : `${inv.toolbox.length} toolbox tools exist only in one runtime`, `${inv.toolbox.join(", ")}: a toolbox entry names a tool built into a runtime. Another runtime has no tool by that name, so the agent loses it.`, "§2.1", "Offer it as an MCP server, or as a site action, so it is described by data.");
  }
  const cruse = isObj(raw.cruse) || config.tools.some((a) => isObj(a) && typeof a.instructions === "string" && /render_cruse|GENERATIVE UI \(CRUSE\)/.test(a.instructions));
  report.features.cruse = cruse;
  if (cruse) {
    add("note", "ui.cruse", "Its agents are told to use the CRUSE interface", "render_cruse (tables, choices, forms, charts) is an extension outside the minimum profile, and widgets are drawn by one runtime. Second Runtime offers the same tool and shows each presentation as text, so nothing is lost here except the look. A runtime with no CRUSE support at all would simply not offer the tool.", "§7", "Nothing to fix. For the widest reach, let the instructions fall back to Markdown when render_cruse is not among the agent's tools.");
  }
  const localPeers = [...inv.peers, ...Object.values(isObj(config.links) ? config.links : {})].filter((ref) => typeof ref === "string" && /^https?:\/\//i.test(ref) && loopback(ref));
  if (localPeers.length && !loopback(input.base || "")) {
    add("loss", "peers.loopback", "A partner address points at the author's own computer", `${localPeers.join(", ")} cannot be reached by a visitor's browser.`, "§3.2", "Replace it with the partner's public https network URL.");
  }
  const plainHttp = [...inv.peers, ...inv.mcps].filter((ref) => typeof ref === "string" && /^http:\/\//i.test(ref) && !loopback(ref));
  if (plainHttp.length) add("loss", "peers.http", "A partner or tool address is not https", `${plainHttp.join(", ")}: browsers refuse http from an https page.`, "§3.3", "Use https addresses.");
  const policyMissing = inv.peers.filter((ref) => /^https?:\/\//i.test(ref) && !manifestAllowsPeer(manifest, originOf(ref)));
  if (policyMissing.length) {
    add("loss", "peers.policy", "The manifest's peer policy does not allow a partner the agents list", `${policyMissing.map((ref) => originOf(ref)).filter((v, i, a) => a.indexOf(v) === i).join(", ")} ${policyMissing.length === 1 ? "is" : "are"} not in allowed_peers, and peer_policy is not open. A runtime that enforces the policy refuses the call.`, "§3.3", "Add the partner's origin to allowed_peers.");
  }

  /* ---- what is page-bound: fine at home, absent elsewhere ---- */
  if (inv.actions.length) {
    const front = config.tools.find((a) => isObj(a) && a.name === inv.front) || {};
    const reach = new Set();
    const walk = (name) => {
      if (reach.has(name)) return;
      reach.add(name);
      const spec = config.tools.find((a) => isObj(a) && a.name === name);
      for (const ref of (spec && Array.isArray(spec.tools) ? spec.tools : [])) if (typeof ref === "string" && classifyTool(config, ref, links) === "agent") walk(ref);
    };
    walk(front.name);
    const elsewhere = inv.peers.length + inv.links.length + inv.mcps.length;
    add("note", "actions.page_bound", `${inv.actions.length} capabilit${inv.actions.length === 1 ? "y is" : "ies are"} page actions`, `${inv.actions.map((a) => actionNameOf(a) || a).join(", ")}. They run on the site's own page. Loaded by another site, the agents keep their instructions but lose these tools${elsewhere ? "" : ", so as a partner this network can only talk"}. Cross-site actions are an extension, not part of the minimum profile.`, "§3.2", "Nothing to fix. To share a read with partners, publish it as an MCP server or through an action bridge.");
  }
  if (inv.mcps.length) add("note", "tools.mcp", `${inv.mcps.length} MCP server${inv.mcps.length === 1 ? "" : "s"}`, `${inv.mcps.join(", ")}. A browser can call ${inv.mcps.length === 1 ? "it" : "them"} only if the server allows the calling origin (CORS), and the visitor is asked first.`, "§3.1");
  if (inv.peers.length || inv.links.length) add("note", "peers.count", `It calls ${inv.peers.length + inv.links.length} other network${inv.peers.length + inv.links.length === 1 ? "" : "s"}`, [...inv.peers, ...inv.links].join(", "), "§3.2");

  /* ---- smaller things ---- */
  for (const warning of check.warnings) {
    if (warning.code === "UNREACHABLE") add("note", "agents.unreachable", "Some agents are never reached", warning.message, "§2.1", "Remove them or list them in a reachable agent's tools.");
    else if (warning.code === "NO_DESCRIPTION") add("note", `agents.description.${warning.agent}`, `'${warning.agent}' has no function.description`, "Calling agents read the description to decide when to use it.", "§2.1", "Add function.description.");
    else if (warning.code === "BROAD_PRIVATE_RULE") add("loss", `private.broad.${warning.agent}`, "A private-context rule passes every field", warning.message, "§5", "Name the fields.");
    else if (warning.code === "NAME_CHARSET") add("note", `agents.name.${warning.agent}`, "An agent name may not survive as a tool name", warning.message, "§2.1");
  }
  const rules = config.tools.filter((a) => isObj(a) && isObj(a.allow)).length;
  report.features.private_rules = rules;
  if (rules) add("good", "private.named", `${rules} agent${rules === 1 ? "" : "s"} state private-context rules`, "Private context crosses a site boundary only for fields a rule names.", "§5");
  const big = config.tools.filter((a) => isObj(a) && typeof a.instructions === "string" && a.instructions.length > 12000).map((a) => a.name);
  if (big.length) add("note", "instructions.size", "Very long instructions", `${big.join(", ")}: more than 12,000 characters are sent with every model request of that agent, on the visitor's key.`, "§2.1", "Move reference data behind a read action.");
  report.features.commondefs = isObj(raw.commondefs);
  report.features.link_slots = isObj(raw.link_slots) ? Object.keys(raw.link_slots).length : 0;
  report.features.model_hint = Boolean(isObj(raw.llm_config) && raw.llm_config.model_name);
  report.features.max_steps = Number.isFinite(raw.max_steps) ? raw.max_steps : null;
  report.features.instruction_chars = config.tools.reduce((n, a) => n + (isObj(a) && typeof a.instructions === "string" ? a.instructions.length : 0), 0);
  const router = isObj(manifest.llm_router) ? manifest.llm_router : {};
  report.features.router = router.publisher_funded ? "publisher-funded" : router.mock || /^browser:/i.test(String(router.base_url || "")) ? "scripted default + BYOK" : router.base_url ? "BYOK" : "not declared";
  report.features.router_host = /^https?:/i.test(String(router.base_url || "")) ? new URL(router.base_url).host : "";

  add("good", "network.valid", "It passes validation", `${inv.agents.length} agent${inv.agents.length === 1 ? "" : "s"}, front agent '${inv.front}', every reference resolves.`, "§3.1");
  buildGraph(report, config, inv, links);
  return finish();
}

function buildGraph(report, config, inv, links) {
  const nodes = new Map();
  const edges = [];
  const node = (id, label, kind) => { if (!nodes.has(id)) nodes.set(id, { id, label, kind }); return id; };
  for (const item of Array.isArray(config.tools) ? config.tools : []) {
    if (!isObj(item) || typeof item.name !== "string" || item.class || item.toolbox) continue;
    const from = node(item.name, item.name, item.name === inv.front ? "front" : "agent");
    for (const ref of Array.isArray(item.tools) ? item.tools : []) {
      const kind = classifyTool(config, ref, links);
      const label = isObj(ref) ? String(ref.url || "MCP") : String(ref);
      let short = label;
      if (kind === "action") short = actionNameOf(label) || label;
      else if (kind === "remote" && /^https?:/i.test(label)) { try { short = `${peerOf(label, "https://x").name} @ ${new URL(label).host}`; } catch { short = label; } } else if (kind === "mcp") { try { short = `MCP @ ${new URL(label, "https://x").host}`; } catch { short = "MCP"; } }
      edges.push({ from, to: node(kind === "agent" ? label : `${kind}:${label}`, short, kind) });
    }
  }
  report.graph = { nodes: Array.from(nodes.values()), edges };
}

/** A report as Markdown, for a README, an issue or a pull request. */
export function toMarkdown(report, url) {
  const marks = { block: "BLOCKS", loss: "LOSS", note: "note", good: "ok" };
  const lines = [`# Portability report: ${report.name || "(no network)"}`, "", `- Network: ${url || report.base}`, `- Verdict: **${report.label}** — ${report.line}`, `- Checked with Second Runtime (MVP Profile 0.3) on ${new Date().toISOString().slice(0, 10)}`, ""];
  if (report.front) lines.push(`Front agent \`${report.front}\`; ${report.counts.agents} agents, ${report.counts.actions} page actions, ${report.counts.peers + report.counts.links} partner networks, ${report.counts.mcps} MCP servers.`, "");
  lines.push("| | Finding | Spec | What to do |", "|---|---|---|---|");
  for (const f of report.findings) lines.push(`| ${marks[f.level]} | **${f.title}.** ${f.detail.replace(/\|/g, "\\|")} | ${f.spec} | ${f.fix || ""} |`);
  return lines.join("\n");
}
