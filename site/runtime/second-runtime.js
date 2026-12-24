/*!
 * Second Runtime 0.1.0
 * An independent browser runtime for the open agentic web.
 *
 * Implements the "Minimum Viable Specification for a Worldwide Agentic Web",
 * MVP Profile 0.3 (Cognizant AI Lab, 18 November 2026):
 * https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md
 *
 * One file, no dependencies, no build step. It has no DOM code: a page gives it
 * three small callbacks (confirm, consent, announce) or mounts the optional
 * element in second-runtime-ui.js. It also runs under Node 22+ for tests.
 *
 * Section marks such as [§3.1] point at the spec sentence a block implements.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

export const VERSION = "0.1.0";
export const PROFILE = "MVP Profile 0.3";

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

/**
 * Every failure the runtime reports carries a stable code, so a page can show
 * the right message and a test can assert on it.
 */
export class RuntimeError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.name = "RuntimeError";
    this.code = code;
    if (detail !== undefined) this.detail = detail;
  }
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const clone = (v) => (v === undefined ? v : JSON.parse(JSON.stringify(v)));
const clip = (text, max) => {
  const s = String(text == null ? "" : text);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};
let counter = 0;
const uid = (prefix) => `${prefix}_${Date.now().toString(36)}_${(counter += 1).toString(36)}`;

/** SHA-256 of a text, as lower-case hex. Used to pin a peer's published network. */
export async function sha256Hex(text) {
  const bytes = new TextEncoder().encode(String(text));
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/* ------------------------------------------------------------------ */
/* The network data model  [§2, §2.1, §2.2]                            */
/* ------------------------------------------------------------------ */

/** Prefixes that mark a tool name as a site action registered by the page. */
export const ACTION_PREFIXES = ["website_", "action:", "site_action:", "site_action_"];

/** The page-side name of a site action tool, or null: "website_get_menu" -> "get_menu". */
export function actionNameOf(ref) {
  if (typeof ref !== "string") return null;
  for (const prefix of ACTION_PREFIXES) {
    if (ref.startsWith(prefix) && ref.length > prefix.length) return ref.slice(prefix.length);
  }
  return null;
}

/** True for a URL that names an MCP server, by the Neuro SAN convention. */
export function isMcpRef(ref) {
  if (typeof ref !== "string" || !/^https?:\/\//i.test(ref)) return false;
  const low = ref.toLowerCase();
  return low.includes("/mcp/") || low.endsWith("/mcp") || low.includes("//mcp.") || low.includes(".mcp.");
}

/** Keys that a network may set once at the top as defaults for every agent. */
const DEFAULT_KEYS = ["llm_config", "max_steps", "max_iterations", "max_execution_seconds", "verbose"];

/**
 * Resolve a published network into the form the runtime executes: fill
 * commondefs.replacement_strings ({token}) and replacement_values, and push
 * top-level defaults down to each agent. The input is not changed.
 */
export function resolveNetwork(raw) {
  if (!isObj(raw)) throw new RuntimeError("INVALID_NETWORK", "The network definition is not a JSON object.");
  const defs = isObj(raw.commondefs) ? raw.commondefs : {};
  const strings = isObj(defs.replacement_strings) ? defs.replacement_strings : {};
  const values = isObj(defs.replacement_values) ? defs.replacement_values : {};
  const fill = (v) => {
    if (typeof v === "string") {
      if (own(values, v)) return clone(values[v]);
      return v.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) =>
        own(strings, key) && typeof strings[key] === "string" ? strings[key] : match);
    }
    if (Array.isArray(v)) return v.map(fill);
    if (isObj(v)) {
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = fill(x);
      return out;
    }
    return v;
  };
  const config = fill(raw);
  for (const agent of Array.isArray(config.tools) ? config.tools : []) {
    if (!isObj(agent)) continue;
    if (typeof agent.name === "string") agent.name = agent.name.trim();
    for (const key of DEFAULT_KEYS) {
      if (!own(config, key)) continue;
      if (isObj(config[key]) && isObj(agent[key])) agent[key] = { ...clone(config[key]), ...agent[key] };
      else if (!own(agent, key)) agent[key] = clone(config[key]);
    }
  }
  return config;
}

const specFor = (config, name) => {
  for (const item of Array.isArray(config.tools) ? config.tools : []) {
    if (isObj(item) && item.name === name) return item;
  }
  return null;
};

/**
 * Say what one entry of an agent's tools list is.
 *
 * Returns "agent", "action" (a site action), "mcp", "remote" (a peer network
 * URL, or /name on the same site), "link" (a named peer link), "coded",
 * "toolbox" or "missing".
 */
export function classifyTool(config, ref, links = {}) {
  if (isObj(ref)) return "mcp";
  if (typeof ref !== "string" || !ref.trim()) return "missing";
  if (isMcpRef(ref)) return "mcp";
  const spec = specFor(config, ref);
  if (spec) {
    if (spec.class) return "coded";
    if (spec.toolbox) return actionNameOf(String(spec.toolbox)) || actionNameOf(ref) ? "action" : "toolbox";
    return "agent";
  }
  if (/^https?:\/\//i.test(ref) || ref.startsWith("/")) return "remote";
  if (isObj(config.links) && typeof config.links[ref] === "string") return "link";
  if (isObj(links) && typeof links[ref] === "string") return "link";
  if (isObj(config.link_slots) && own(config.link_slots, ref)) return "link";
  if (actionNameOf(ref)) return "action";
  return "missing";
}

/** The agent a run starts at: the manifest's front_man, else the first agent with instructions. */
export function findFrontAgent(config, declared) {
  if (typeof declared === "string" && declared) return declared;
  for (const item of Array.isArray(config.tools) ? config.tools : []) {
    if (isObj(item) && item.instructions && !item.class && !item.toolbox) return item.name;
  }
  return null;
}

/**
 * Validate a resolved network before any model call. [§3.1 "Parse and validate"]
 *
 * Returns { errors, warnings, inventory }. A network with errors must not run.
 * Each finding is { code, message } with the agent or reference it is about.
 */
export function validateNetwork(config, options = {}) {
  const errors = [];
  const warnings = [];
  const inventory = { front: null, agents: [], actions: [], peers: [], links: [], mcps: [], coded: [], toolbox: [], unreachable: [] };
  const err = (code, message, extra) => errors.push({ code, message, ...extra });
  const warn = (code, message, extra) => warnings.push({ code, message, ...extra });
  const links = options.links || {};

  if (!isObj(config)) {
    err("MALFORMED", "The network definition is not an object.");
    return { errors, warnings, inventory };
  }
  if (!Array.isArray(config.tools) || config.tools.length === 0) {
    err("NO_AGENTS", "The network has no 'tools' list of agents.");
    return { errors, warnings, inventory };
  }

  // [§2, §2.2] Published data must be resolved: no ${...} left anywhere.
  const scan = (v, path) => {
    if (typeof v === "string") {
      if (/\$\{[^}]*\}/.test(v)) err("UNRESOLVED_SUBSTITUTION", `Unresolved substitution at ${path}: published networks must be fully resolved.`, { path });
    } else if (Array.isArray(v)) v.forEach((x, i) => scan(x, `${path}[${i}]`));
    else if (isObj(v)) for (const [k, x] of Object.entries(v)) scan(x, path ? `${path}.${k}` : k);
  };
  scan(config, "");

  // [§2.1] Unique names.
  const seen = new Set();
  for (const item of config.tools) {
    if (!isObj(item) || typeof item.name !== "string" || !item.name.trim()) {
      err("UNNAMED", "Every entry of 'tools' must be an object with a name.");
      continue;
    }
    if (seen.has(item.name)) err("DUPLICATE_AGENT", `Two entries are named '${item.name}'. Names must be unique in a network.`, { agent: item.name });
    seen.add(item.name);
    if (!/^[A-Za-z0-9_.-]+$/.test(item.name)) warn("NAME_CHARSET", `'${item.name}' has characters outside A-Z, a-z, 0-9, '_', '-', '.', which model tool names and URLs may not carry.`, { agent: item.name });
  }

  // [§1.2, §3.1] A valid front agent.
  const front = findFrontAgent(config, options.frontMan);
  inventory.front = front;
  const frontSpec = front ? specFor(config, front) : null;
  if (!frontSpec) err("INVALID_FRONT_AGENT", `The front agent '${front || "(none)"}' is not an agent of this network.`, { agent: front });
  else if (frontSpec.class || frontSpec.toolbox) err("INVALID_FRONT_AGENT", `The front agent '${front}' is a tool, not an agent.`, { agent: front });
  else if (!frontSpec.instructions) err("INVALID_FRONT_AGENT", `The front agent '${front}' has no instructions, so it cannot run on a model.`, { agent: front });

  // [§2.1, §3.1] Every reference resolves.
  const pushUnique = (list, value) => { if (!list.includes(value)) list.push(value); };
  for (const item of config.tools) {
    if (!isObj(item) || typeof item.name !== "string") continue;
    if (item.class) { pushUnique(inventory.coded, item.name); continue; }
    if (item.toolbox) {
      if (actionNameOf(String(item.toolbox)) || actionNameOf(item.name)) pushUnique(inventory.actions, item.name);
      else pushUnique(inventory.toolbox, item.name);
      continue;
    }
    inventory.agents.push(item.name);
    if (!item.instructions) warn("NO_INSTRUCTIONS", `Agent '${item.name}' has no instructions.`, { agent: item.name });
    const fn = isObj(item.function) ? item.function : null;
    if (!fn || typeof fn.description !== "string" || !fn.description.trim()) {
      warn("NO_DESCRIPTION", `Agent '${item.name}' has no function.description, so callers cannot tell when to use it.`, { agent: item.name });
    }
    if (item.tools !== undefined && !Array.isArray(item.tools)) {
      err("MALFORMED", `Agent '${item.name}': 'tools' must be a list.`, { agent: item.name });
      continue;
    }
    for (const ref of item.tools || []) {
      const kind = classifyTool(config, ref, links);
      const label = isObj(ref) ? String(ref.url || "(MCP descriptor)") : String(ref);
      if (kind === "missing") err("MISSING_REFERENCE", `Agent '${item.name}' lists '${label}', which is not an agent, tool, link or URL this network defines.`, { agent: item.name, ref: label });
      else if (kind === "mcp") {
        const url = isObj(ref) ? ref.url : ref;
        if (typeof url !== "string" || !url.trim()) err("MALFORMED", `Agent '${item.name}' lists an MCP descriptor with no url.`, { agent: item.name });
        else pushUnique(inventory.mcps, url);
      } else if (kind === "remote") pushUnique(inventory.peers, label);
      else if (kind === "link") pushUnique(inventory.links, label);
      else if (kind === "action") pushUnique(inventory.actions, label);
    }
    // [§2.1, §5] Private-context rules must name their fields.
    for (const [dir, rule] of slyRules(item)) {
      if (rule === true || (Array.isArray(rule) && rule.includes("*")) || (isObj(rule) && own(rule, "*"))) {
        warn("BROAD_PRIVATE_RULE", `Agent '${item.name}': allow.${dir}.sly_data passes every private field. Name the fields instead.`, { agent: item.name });
      }
    }
  }

  // [§3.1] "unsupported executable definitions": this runtime runs no publisher code.
  for (const name of inventory.coded) {
    err("UNSUPPORTED_EXECUTABLE", `'${name}' is a coded tool (class). Second Runtime does not execute publisher-supplied code, so it refuses this network rather than run it without the tool.`, { agent: name });
  }

  // Reachability from the front agent (a warning: the network still runs).
  if (frontSpec) {
    const reached = new Set();
    const walk = (name) => {
      if (reached.has(name)) return;
      reached.add(name);
      const spec = specFor(config, name);
      for (const ref of (spec && Array.isArray(spec.tools) ? spec.tools : [])) {
        if (typeof ref === "string" && specFor(config, ref)) walk(ref);
      }
    };
    walk(front);
    for (const name of inventory.agents) if (!reached.has(name)) inventory.unreachable.push(name);
    if (inventory.unreachable.length) warn("UNREACHABLE", `No path from the front agent reaches: ${inventory.unreachable.join(", ")}.`, {});
  }
  return { errors, warnings, inventory };
}

/** The sly_data rules an agent states, as [direction, rule] pairs. */
function slyRules(spec) {
  const out = [];
  const allow = isObj(spec.allow) ? spec.allow : null;
  if (!allow) return out;
  for (const dir of ["to_downstream", "from_downstream", "to_upstream"]) {
    if (isObj(allow[dir]) && own(allow[dir], "sly_data")) out.push([dir, allow[dir].sly_data]);
  }
  if (own(allow, "sly_data") && !(isObj(allow.to_downstream) && own(allow.to_downstream, "sly_data"))) out.push(["to_downstream", allow.sly_data]);
  return out;
}
const ruleOf = (spec, dir) => {
  for (const [d, rule] of slyRules(spec || {})) if (d === dir) return rule;
  return null;
};

/**
 * Keep only the private-context fields a rule names. [§2.1, §5 "Private context by exception"]
 * A rule is a list of names, a {name: true | false | "new_name"} map, or false.
 * Anything else, including a missing rule, passes nothing.
 */
export function filterPrivate(context, rule) {
  const out = {};
  if (!isObj(context) || rule === null || rule === undefined || rule === false) return out;
  let pairs = [];
  if (rule === true) pairs = Object.keys(context).map((k) => [k, true]);
  else if (Array.isArray(rule)) pairs = rule.filter((k) => typeof k === "string").map((k) => [k, true]);
  else if (isObj(rule)) pairs = Object.entries(rule);
  for (const [key, to] of pairs) {
    if (key === "__proto__" || to === false || to === null || !own(context, key)) continue;
    const name = typeof to === "string" && to && to !== "__proto__" ? to : key;
    out[name] = context[key];
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Argument validation: a small JSON Schema subset  [§3.1]             */
/* ------------------------------------------------------------------ */

const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : Number.isInteger(v) ? "integer" : typeof v);

/** Check a value against a schema. Returns a list of plain-language problems; empty means valid. */
export function validateArgs(schema, value, path = "arguments") {
  const problems = [];
  if (!isObj(schema)) return problems;
  if (own(schema, "const") && JSON.stringify(schema.const) !== JSON.stringify(value)) problems.push(`${path} must be ${JSON.stringify(schema.const)}`);
  if (Array.isArray(schema.enum) && !schema.enum.some((e) => JSON.stringify(e) === JSON.stringify(value))) {
    problems.push(`${path} must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(", ")}`);
  }
  if (schema.type !== undefined) {
    const wanted = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = typeOf(value);
    const ok = wanted.some((t) => t === actual || (t === "number" && actual === "integer") || (t === "object" && actual === "object"));
    if (!ok) {
      problems.push(`${path} must be ${wanted.join(" or ")}, not ${actual}`);
      return problems;
    }
  }
  if (typeof value === "string") {
    if (Number.isFinite(schema.minLength) && value.length < schema.minLength) problems.push(`${path} is shorter than ${schema.minLength} characters`);
    if (Number.isFinite(schema.maxLength) && value.length > schema.maxLength) problems.push(`${path} is longer than ${schema.maxLength} characters`);
    if (typeof schema.pattern === "string") {
      try { if (!new RegExp(schema.pattern).test(value)) problems.push(`${path} does not match ${schema.pattern}`); } catch { /* a bad pattern checks nothing */ }
    }
    if (schema.format === "uri" || schema.format === "url") {
      try { new URL(value); } catch { problems.push(`${path} is not a URL`); }
    }
  }
  if (typeof value === "number") {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) problems.push(`${path} is below ${schema.minimum}`);
    if (Number.isFinite(schema.maximum) && value > schema.maximum) problems.push(`${path} is above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) problems.push(`${path} has fewer than ${schema.minItems} items`);
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) problems.push(`${path} has more than ${schema.maxItems} items`);
    if (isObj(schema.items)) value.forEach((item, i) => problems.push(...validateArgs(schema.items, item, `${path}[${i}]`)));
  }
  if (isObj(value)) {
    const props = isObj(schema.properties) ? schema.properties : {};
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!own(value, key)) problems.push(`${path}.${key} is required`);
    }
    for (const [key, item] of Object.entries(value)) {
      if (own(props, key)) problems.push(...validateArgs(props[key], item, `${path}.${key}`));
      else if (schema.additionalProperties === false) problems.push(`${path}.${key} is not an accepted field`);
    }
  }
  return problems;
}

/* ------------------------------------------------------------------ */
/* Published files and peers  [§3.2, §3.3]                             */
/* ------------------------------------------------------------------ */

const stripSlash = (s) => String(s).replace(/\/+$/, "");
export const originOf = (url) => { try { return new URL(url).origin; } catch { return ""; } };
const isLoopback = (url) => { try { return /^(localhost|127\.0\.0\.1|\[::1\])$/i.test(new URL(url).hostname); } catch { return false; } };

/** Resolve a manifest's hocon value against the site base (the folder of agent-manifest.json). */
export function resolveArtifactUrl(base, path) {
  if (/^https?:\/\//i.test(path)) return path;
  return new URL(String(path).replace(/^\/+/, ""), `${stripSlash(base)}/`).href;
}

/**
 * Split a peer-network reference into its site base and network name.
 * "https://peer.example/agents/transit" -> base "https://peer.example/agents", name "transit". [§3.2 "Reference"]
 */
export function peerOf(ref, base) {
  const target = new URL(ref, `${stripSlash(base)}/`);
  target.search = "";
  target.hash = "";
  const parts = target.pathname.split("/").filter(Boolean);
  const last = parts.pop();
  if (!last) throw new RuntimeError("BAD_REFERENCE", `'${ref}' names no network: a network URL ends in the network's name.`);
  let name = last;
  try { name = decodeURIComponent(last); } catch { /* keep as written */ }
  const folder = stripSlash(new URL("./", target).href);
  return { base: folder, name, url: `${folder}/${last}`, key: `${folder}::${name}`, origin: target.origin };
}

/** Parse a published network file. JSON is the web serialization this runtime reads. [§2, §3.3] */
export function parseNetworkText(text) {
  try {
    const value = JSON.parse(text);
    if (!isObj(value)) throw new Error("not an object");
    return value;
  } catch (cause) {
    const looksHtml = /^\s*</.test(String(text));
    throw new RuntimeError("PARSE_FAILED", looksHtml
      ? "The address returned a web page, not a network file."
      : "The network file is not JSON. Second Runtime reads the resolved JSON serialization (spec §2, §3.3).", String(cause && cause.message));
  }
}

/** True when the caller's manifest lets its agents contact this origin. [§3.3 peer policy] */
export function manifestAllowsPeer(manifest, origin) {
  const norm = (o) => { try { return new URL(o).origin.toLowerCase(); } catch { return String(o || "").toLowerCase(); } };
  const target = norm(origin);
  const policy = isObj(manifest && manifest.peer_policy) ? manifest.peer_policy : {};
  const denied = Array.isArray(policy.deny_origins) ? policy.deny_origins.map(norm) : [];
  if (denied.includes(target)) return false;
  if (String(policy.mode || "").toLowerCase() === "open") return true;
  const allowed = Array.isArray(manifest && manifest.allowed_peers) ? manifest.allowed_peers.map(norm) : [];
  return allowed.includes(target);
}

/* ------------------------------------------------------------------ */
/* Model routers  [§4]                                                 */
/* ------------------------------------------------------------------ */

/**
 * Router presets. Each is an OpenAI-compatible endpoint that accepts calls
 * from a browser. `prefixes` let a pasted key pick its provider.
 */
export const PROVIDERS = [
  { id: "openrouter", name: "OpenRouter", baseUrl: "https://openrouter.ai/api/v1", model: "google/gemma-4-31b-it:free", prefixes: ["sk-or-"], keyUrl: "https://openrouter.ai/settings/keys", note: "Free models available" },
  { id: "otari", name: "Otari", baseUrl: "https://api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash", prefixes: ["otk_"], keyUrl: "https://otari.ai/", note: "Mozilla.ai gateway" },
  { id: "otari-eu", name: "Otari (EU)", baseUrl: "https://eu.api.otari.ai/api/v1", model: "alibaba/qwen3.8-flash", prefixes: ["otk_v1_eu_"], keyUrl: "https://otari.ai/", note: "EU region keys" },
  { id: "google", name: "Google AI Studio", baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai", model: "models/gemini-3.8-flash", prefixes: ["AIza", "AQ."], keyUrl: "https://aistudio.google.com/apikey", note: "Free tier" },
  { id: "groq", name: "Groq", baseUrl: "https://api.groq.com/openai/v1", model: "openai/gpt-oss-120b", prefixes: ["gsk_"], keyUrl: "https://console.groq.com/keys", note: "Free tier" },
  { id: "openai", name: "OpenAI", baseUrl: "https://api.openai.com/v1", model: "gpt-5.5", prefixes: ["sk-proj-", "sk-svcacct-", "sk-"], keyUrl: "https://platform.openai.com/api-keys", note: "Billing required" },
  { id: "anthropic", name: "Anthropic", baseUrl: "https://api.anthropic.com/v1", model: "claude-sonnet-4-6", prefixes: ["sk-ant-"], keyUrl: "https://console.anthropic.com/settings/keys", note: "Billing required" },
  { id: "huggingface", name: "Hugging Face", baseUrl: "https://router.huggingface.co/v1", model: "openai/gpt-oss-120b", prefixes: ["hf_"], keyUrl: "https://huggingface.co/settings/tokens", note: "Inference Providers" },
];

/** The preset whose longest key prefix matches, or null. */
export function providerForKey(key) {
  const text = String(key || "").trim();
  let best = null;
  let length = 0;
  for (const provider of PROVIDERS) {
    for (const prefix of provider.prefixes) {
      if (text.startsWith(prefix) && prefix.length > length) { best = provider; length = prefix.length; }
    }
  }
  return best;
}

/**
 * An OpenAI-compatible chat-completions client. The key is attached to this
 * one request and nowhere else. [§4 "Credential handling"]
 */
export class ChatCompletionsRouter {
  constructor({ baseUrl, apiKey = "", model = "", name = "", fetchImpl } = {}) {
    this.kind = "live";
    this.baseUrl = stripSlash(baseUrl || "");
    this.model = model;
    this.name = name || originOf(this.baseUrl);
    this._key = apiKey;
    this._fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
  }

  /** What may be shown or traced about this router. Never the key. */
  describe() {
    return { kind: this.kind, name: this.name, origin: originOf(this.baseUrl), model: this.model, keyed: Boolean(this._key) };
  }

  async complete({ model, messages, tools, signal, onDelta }) {
    if (!this.baseUrl) throw new RuntimeError("SETUP_REQUIRED", "No model router is set. Open AI model settings and choose a provider.");
    const preset = PROVIDERS.find((p) => stripSlash(p.baseUrl) === this.baseUrl);
    if (!this._key && preset) {
      // [§4 "Static BYOK option"] a missing key stops the call with a clear setup error.
      throw new RuntimeError("SETUP_REQUIRED", `${preset.name} needs an API key. Paste yours under AI model settings; it stays in this browser.`);
    }
    const body = { model: model || this.model, messages, stream: true };
    if (Array.isArray(tools) && tools.length) { body.tools = tools; body.tool_choice = "auto"; }
    const headers = { "Content-Type": "application/json" };
    if (this._key) headers.Authorization = `Bearer ${this._key}`;
    if (/(^|\.)api\.anthropic\.com$/i.test(new URL(this.baseUrl).hostname)) headers["anthropic-dangerous-direct-browser-access"] = "true";
    let response;
    try {
      response = await this._fetch(`${this.baseUrl}/chat/completions`, {
        method: "POST", headers, body: JSON.stringify(body), signal, credentials: "omit", referrerPolicy: "no-referrer",
      });
    } catch (cause) {
      if (signal && signal.aborted) throw cause;
      throw new RuntimeError("MODEL_UNREACHABLE", `The model router at ${originOf(this.baseUrl)} could not be reached from this page. It may be down, or it may not accept calls from a browser (CORS).`);
    }
    if (!response.ok) {
      let detail = "";
      try { detail = clip((await response.text()).replace(/\s+/g, " "), 240); } catch { /* no body */ }
      const hints = { 400: "the request was refused; check the model name", 401: "the key was refused", 402: "the account is out of credit", 403: "the key may not use this model", 404: "the model or address was not found", 429: "the provider is rate-limiting this key" };
      const hint = hints[response.status] || (response.status >= 500 ? "the provider had an error; try again" : "the request failed");
      throw new RuntimeError("MODEL_ERROR", `The model router answered ${response.status}: ${hint}.`, { status: response.status, body: this._redact(detail) });
    }
    const type = response.headers.get("Content-Type") || "";
    if (type.includes("text/event-stream")) return this._readStream(response, onDelta);
    const data = await response.json();
    const message = (data.choices && data.choices[0] && data.choices[0].message) || {};
    return {
      text: typeof message.content === "string" ? message.content : "",
      toolCalls: (message.tool_calls || []).map((call, i) => ({ id: call.id || uid("call"), name: (call.function && call.function.name) || "", argumentsText: (call.function && call.function.arguments) || "{}", index: i })),
      usage: data.usage || null,
      model: data.model || body.model,
    };
  }

  _redact(text) {
    return this._key ? String(text).split(this._key).join("[key]") : text;
  }

  /** Read a streamed answer: text pieces, and tool-call pieces gathered by index. */
  async _readStream(response, onDelta) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const calls = [];
    let text = "";
    let buffer = "";
    let usage = null;
    let model = "";
    const take = (line) => {
      if (!line.startsWith("data:")) return;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") return;
      let event;
      try { event = JSON.parse(payload); } catch { return; }
      if (event.usage) usage = event.usage;
      if (event.model) model = event.model;
      const delta = event.choices && event.choices[0] && event.choices[0].delta;
      if (!delta) return;
      if (typeof delta.content === "string" && delta.content) {
        text += delta.content;
        if (onDelta) onDelta(delta.content);
      }
      for (const piece of delta.tool_calls || []) {
        const index = Number.isInteger(piece.index) ? piece.index : calls.length ? calls.length - 1 : 0;
        if (!calls[index]) calls[index] = { id: "", name: "", argumentsText: "", index };
        if (piece.id) calls[index].id = piece.id;
        if (piece.function && piece.function.name) calls[index].name += piece.function.name;
        if (piece.function && typeof piece.function.arguments === "string") calls[index].argumentsText += piece.function.arguments;
      }
    };
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut = buffer.indexOf("\n");
      while (cut >= 0) {
        take(buffer.slice(0, cut).replace(/\r$/, ""));
        buffer = buffer.slice(cut + 1);
        cut = buffer.indexOf("\n");
      }
    }
    if (buffer.trim()) take(buffer.trim());
    const toolCalls = calls.filter(Boolean).map((c) => ({ ...c, id: c.id || uid("call"), argumentsText: c.argumentsText || "{}" }));
    return { text, toolCalls, usage, model };
  }
}

/* ------------------------------------------------------------------ */
/* CRUSE presentations as text  [§7 extension, optional]               */
/* ------------------------------------------------------------------ */

/**
 * Turn a CRUSE presentation ({ version, components: [{ kind, ... }] }) into
 * Markdown. Most published networks tell their agents to call render_cruse for
 * tables, choices and forms; this lets them work on a runtime that draws no
 * widgets. Unknown or unsafe kinds (html, action) are left out and counted.
 */
export function presentationToMarkdown(payload) {
  const list = isObj(payload) && Array.isArray(payload.components) ? payload.components : [payload];
  const out = [];
  let skipped = 0;
  const cell = (v) => String(v == null ? "" : v).replace(/\|/g, "/").replace(/\s+/g, " ");
  for (const item of list) {
    if (!isObj(item)) { skipped += 1; continue; }
    const kind = item.kind || (isObj(item.schema) ? "form" : isObj(item.fields) ? "info" : "");
    const part = [];
    if (typeof item.title === "string" && item.title.trim()) part.push(`**${item.title.trim()}**`);
    if (kind === "table" && Array.isArray(item.columns) && Array.isArray(item.rows)) {
      part.push([`| ${item.columns.map(cell).join(" | ")} |`, `| ${item.columns.map(() => "---").join(" | ")} |`, ...item.rows.filter(Array.isArray).map((row) => `| ${row.map(cell).join(" | ")} |`)].join("\n"));
    } else if (kind === "choice" && Array.isArray(item.options)) {
      part.push(item.options.filter(isObj).map((o, i) => `${i + 1}. **${cell(o.title ?? o.value)}**${o.subtitle ? ` — ${cell(o.subtitle)}` : ""}${o.meta ? ` (${cell(o.meta)})` : ""}`).join("\n"), "Reply with your choice.");
    } else if (kind === "form" && isObj(item.schema) && isObj(item.schema.properties)) {
      const required = Array.isArray(item.schema.required) ? item.schema.required : [];
      part.push(Object.entries(item.schema.properties).filter(([, f]) => isObj(f)).map(([key, f]) => `- ${cell(f.title || key)}${required.includes(key) ? " (needed)" : ""}${Array.isArray(f.enum) ? `: one of ${f.enum.map(cell).join(", ")}` : f.format ? ` (${cell(f.format)})` : ""}`).join("\n"), "Reply with these details.");
    } else if (kind === "info" && isObj(item.fields)) {
      part.push(Object.entries(item.fields).map(([label, value]) => `- **${cell(label)}**: ${cell(typeof value === "object" ? JSON.stringify(value) : value)}`).join("\n"));
    } else if (kind === "report" && typeof item.markdown === "string") {
      part.push(item.markdown.trim());
    } else if (kind === "chart" && Array.isArray(item.labels) && Array.isArray(item.series)) {
      const series = item.series.filter(isObj);
      part.push([`| | ${series.map((s) => cell(s.name)).join(" | ")} |`, `| --- | ${series.map(() => "---").join(" | ")} |`, ...item.labels.map((label, i) => `| ${cell(label)} | ${series.map((s) => cell(Array.isArray(s.values) ? s.values[i] : "") + (item.unit ? ` ${cell(item.unit)}` : "")).join(" | ")} |`)].join("\n"));
      if (typeof item.summary === "string" && item.summary.trim()) part.push(item.summary.trim());
    } else if (kind === "confirm" && typeof item.confirmText === "string") {
      part.push(`${item.confirmText.trim()} Reply yes or no.`);
    } else { skipped += 1; continue; }
    out.push(part.join("\n\n"));
  }
  return { markdown: out.join("\n\n"), shown: out.length, skipped };
}

const CRUSE_PARAMETERS = { type: "object", properties: { version: { type: "integer" }, components: { type: "array", items: { type: "object" }, minItems: 1 } }, required: ["components"] };

/* ------------------------------------------------------------------ */
/* MCP: a minimal Streamable HTTP client  [§3.1 "grounded capabilities"] */
/* ------------------------------------------------------------------ */

export class McpClient {
  constructor(url, fetchImpl) {
    this.url = url;
    this._fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this._id = 0;
    this._session = "";
    this._protocol = "";
    this.ready = false;
  }

  async _rpc(method, params, notify = false) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (this._session) headers["Mcp-Session-Id"] = this._session;
    if (this._protocol) headers["MCP-Protocol-Version"] = this._protocol;
    const message = { jsonrpc: "2.0", method };
    if (params !== undefined) message.params = params;
    if (!notify) message.id = (this._id += 1);
    // A public tool server gets no cookies and no model key. [§3.4, §5 "MCP disclosure"]
    const response = await this._fetch(this.url, { method: "POST", headers, body: JSON.stringify(message), credentials: "omit", redirect: "error", referrerPolicy: "no-referrer" });
    const session = response.headers.get("Mcp-Session-Id");
    if (session) this._session = session;
    if (notify) return null;
    if (!response.ok) throw new RuntimeError("MCP_ERROR", `The MCP server answered ${response.status}.`);
    let reply = null;
    if ((response.headers.get("Content-Type") || "").includes("text/event-stream")) {
      for (const line of (await response.text()).split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        try {
          const event = JSON.parse(line.slice(5).trim());
          if (event && event.id === message.id) reply = event;
        } catch { /* not a JSON event */ }
      }
    } else reply = await response.json();
    if (!reply) throw new RuntimeError("MCP_ERROR", "The MCP server sent no answer.");
    if (reply.error) throw new RuntimeError("MCP_ERROR", `MCP tool error: ${clip(reply.error.message || "error", 200)}`);
    return reply.result || {};
  }

  async connect() {
    if (this.ready) return;
    const result = await this._rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "second-runtime", version: VERSION } });
    this._protocol = result.protocolVersion || "2025-06-18";
    await this._rpc("notifications/initialized", undefined, true);
    this.ready = true;
  }

  async listTools() {
    await this.connect();
    const result = await this._rpc("tools/list", {});
    return Array.isArray(result.tools) ? result.tools : [];
  }

  async callTool(name, args) {
    await this.connect();
    const result = await this._rpc("tools/call", { name, arguments: args || {} });
    const text = (Array.isArray(result.content) ? result.content : []).filter((c) => c && c.type === "text").map((c) => c.text).join("\n");
    if (result.isError) return `MCP tool error: ${clip(text || "the tool reported an error", 2000)}`;
    return text || JSON.stringify(result.structuredContent ?? result);
  }
}

/* ------------------------------------------------------------------ */
/* The runtime  [§3]                                                   */
/* ------------------------------------------------------------------ */

/** Execution limits. A network may lower max_steps; nothing can raise these. [§3.1 "Bound execution"] */
export const DEFAULT_LIMITS = Object.freeze({
  maxSteps: 12, // model requests per agent invocation
  maxDepth: 5, // agents and networks nested inside each other
  maxInvocations: 24, // agent invocations per visitor message
  maxRemoteCalls: 4, // peer networks and MCP calls per visitor message
  maxElapsedMs: 120000, // per visitor message, not counting time a question waits for the visitor
  actionTimeoutMs: 15000,
  historyMessages: 12, // earlier user/assistant messages kept for the front agent
  fetchTimeoutMs: 15000,
});

const DEFAULT_PARAMETERS = { type: "object", properties: { request: { type: "string", description: "The request in plain language." } }, required: ["request"] };
const toolName = (text) => String(text).replace(/[^A-Za-z0-9_-]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 60) || "tool";
const memoryStore = () => {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: (k) => { map.delete(k); } };
};

export class SecondRuntime {
  /**
   * Load a site's manifest and one of its networks, validate it, and return a
   * runtime ready to run. Nothing is sent to a model here.
   *
   * options:
   *   siteBase   folder that holds agent-manifest.json (default: the page's folder)
   *   network    network name (default: the manifest's first)
   *   actions    site actions: [{ name, description, parameters, effect, handler }]
   *   host       { confirm(proposal), consent(request), announce(proposal) } — the page's questions
   *   router     a router object, or omitted to use the saved BYOK profile or the site default
   *   demoRouter the router used when the manifest's default is browser://... (a scripted model)
   *   limits     overrides for DEFAULT_LIMITS (only downwards for max values)
   *   storage    a localStorage-like object (BYOK profile and peer pins)
   *   fetchImpl  fetch replacement (tests)
   */
  static async create(options = {}) {
    const runtime = new SecondRuntime(options);
    await runtime._loadHome(options.network);
    return runtime;
  }

  constructor(options = {}) {
    const here = globalThis.location && /^https?:/.test(globalThis.location.href) ? new URL("./", globalThis.location.href).href : "http://localhost/";
    this.siteBase = stripSlash(options.siteBase ? new URL(options.siteBase, here).href : here);
    this.limits = { ...DEFAULT_LIMITS };
    for (const [key, value] of Object.entries(options.limits || {})) {
      if (own(DEFAULT_LIMITS, key) && Number.isFinite(value) && value > 0) this.limits[key] = Math.min(value, DEFAULT_LIMITS[key] * 4);
    }
    this.host = options.host || {};
    this._fetch = options.fetchImpl || ((...a) => globalThis.fetch(...a));
    this._listeners = new Set();
    this._actions = new Map();
    this._private = {};
    this._history = [];
    this._consent = new Map(); // origin -> true, for this page load [§5 "Consent before contact"]
    this._peers = new Map(); // key -> loaded peer network
    this._fetched = new Map(); // key -> { manifest, text } read by inspect()
    this._mcp = new Map(); // url -> { client, tools }
    this._userLinks = {}; // slot -> url, bound at run time by the page or the visitor [§3.3]
    this._turn = null;
    this._demoRouter = options.demoRouter || null;
    this._router = options.router || null;
    try { this._storage = options.storage || globalThis.localStorage || memoryStore(); } catch { this._storage = memoryStore(); }
    for (const action of options.actions || []) this.registerAction(action);
  }

  /* ---------- events: observable execution without secrets [§5] ---------- */

  /** Subscribe to runtime events. Returns a function that unsubscribes. */
  on(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _emit(type, data = {}) {
    const event = { type, at: Date.now(), turn: this._turn ? this._turn.id : null, ...data };
    for (const listener of this._listeners) {
      try { listener(event); } catch { /* a listener never breaks a run */ }
    }
    return event;
  }

  /* ---------- loading the site's own network ---------- */

  async _loadHome(wanted) {
    const manifest = await this._getJson(`${this.siteBase}/agent-manifest.json`, "the site manifest");
    if (!isObj(manifest) || !Array.isArray(manifest.networks) || !manifest.networks.length) {
      throw new RuntimeError("INVALID_MANIFEST", "agent-manifest.json lists no networks.");
    }
    const entry = wanted ? manifest.networks.find((n) => isObj(n) && n.name === wanted) : manifest.networks[0];
    if (!entry) throw new RuntimeError("NETWORK_NOT_FOUND", `This site's manifest lists no network named '${wanted}'.`);
    let links = {};
    try {
      const file = await this._getJson(`${this.siteBase}/links.json`, "links.json");
      if (isObj(file) && isObj(file.networks) && isObj(file.networks[entry.name])) links = file.networks[entry.name];
    } catch { /* links.json is optional; a missing one binds nothing */ }
    const url = resolveArtifactUrl(this.siteBase, entry.hocon);
    const text = await this._getText(url, "the network definition");
    this.manifest = manifest;
    this.home = await this._compile({ text, entry, base: this.siteBase, url, links, home: true });
    this._emit("ready", { network: this.home.name, front: this.home.front, agents: this.home.inventory.agents, router: this.router().describe() });
    return this.home;
  }

  /** Parse, resolve and validate one network. A network with errors never runs. [§3.1] */
  async _compile({ text, entry, base, url, links = {}, home = false }) {
    const raw = parseNetworkText(text);
    const config = resolveNetwork(raw);
    const report = validateNetwork(config, { frontMan: entry.front_man, links });
    if (report.errors.length) {
      throw new RuntimeError("INVALID_NETWORK", `The network '${entry.name}' is not valid: ${report.errors.map((e) => e.message).join(" ")}`, report);
    }
    return {
      name: entry.name,
      front: report.inventory.front,
      base: stripSlash(base),
      origin: originOf(base),
      key: `${stripSlash(base)}::${entry.name}`,
      url,
      home,
      config,
      links: { ...(isObj(config.links) ? config.links : {}), ...links },
      labels: isObj(config.link_labels) ? config.link_labels : {},
      inventory: report.inventory,
      warnings: report.warnings,
      digest: await sha256Hex(text),
      description: (isObj(config.metadata) && config.metadata.description) || entry.description || "",
    };
  }

  async _getText(url, what, { thirdParty = false } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.limits.fetchTimeoutMs);
    try {
      // Public artifacts are fetched without cookies or keys. [§3.4]
      // A third-party redirect is a new destination, so it is not followed. [§5 "Explicit destinations"]
      const response = await this._fetch(url, { credentials: "omit", redirect: thirdParty ? "error" : "follow", referrerPolicy: "no-referrer", signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw new RuntimeError("FETCH_FAILED", `${what} at ${url} answered ${response.status}.`, { status: response.status, url });
      return await response.text();
    } catch (cause) {
      if (cause instanceof RuntimeError) throw cause;
      const why = controller.signal.aborted ? "did not answer in time" : "could not be read from this page (missing CORS header, a redirect, or the host is down)";
      throw new RuntimeError("FETCH_FAILED", `${what} at ${url} ${why}.`, { url });
    } finally {
      clearTimeout(timer);
    }
  }

  async _getJson(url, what, options) {
    const text = await this._getText(url, what, options);
    try { return JSON.parse(text); } catch {
      throw new RuntimeError("PARSE_FAILED", `${what} at ${url} is not JSON.`, { url });
    }
  }

  /* ---------- site actions [§1.2, §3.1 "Handle local site actions"] ---------- */

  /**
   * Register a capability the page owns. effect is "read", "write" or
   * "irreversible"; anything else is treated as irreversible, so an unlabeled
   * action always asks first.
   */
  registerAction(action) {
    if (!isObj(action) || typeof action.name !== "string" || typeof action.handler !== "function") {
      throw new RuntimeError("BAD_ACTION", "A site action needs a name and a handler.");
    }
    const effect = ["read", "write", "irreversible"].includes(action.effect) ? action.effect : "irreversible";
    this._actions.set(action.name, {
      name: action.name,
      description: String(action.description || action.name),
      parameters: isObj(action.parameters) ? action.parameters : { type: "object", properties: {} },
      effect,
      handler: action.handler,
      summarize: typeof action.summarize === "function" ? action.summarize : null,
      timeoutMs: Number.isFinite(action.timeoutMs) ? action.timeoutMs : this.limits.actionTimeoutMs,
    });
    return this;
  }

  /** The registered actions, without their handlers. */
  actions() {
    return Array.from(this._actions.values(), ({ name, description, parameters, effect }) => ({ name, description, parameters, effect }));
  }

  /* ---------- private context [§2.1, §5] ---------- */

  /** Set a private-context field. It is given to site actions; it is never put in a prompt or a trace. */
  setPrivate(key, value) {
    if (key === "__proto__") return this;
    if (value === undefined) delete this._private[key];
    else this._private[key] = value;
    return this;
  }

  /** The names of the private fields now held. Values are not exposed. */
  privateFields() {
    return Object.keys(this._private);
  }

  /* ---------- named links [§3.3] ---------- */

  /** Bind a named peer link at run time. The published links.json is never changed. */
  bindLink(slot, url) {
    if (!url) delete this._userLinks[slot];
    else this._userLinks[slot] = peerOf(url, this.siteBase).url;
    this._emit("link", { slot, url: this._userLinks[slot] || null });
    return this;
  }

  linkOf(slot) {
    return this._userLinks[slot] || (this.home && this.home.links[slot]) || null;
  }

  /* ---------- the model router [§4] ---------- */

  static PROFILE_KEY = "second-runtime:byok";
  static PINS_KEY = "second-runtime:pins";

  /** The saved BYOK profile, or null. The key stays in this browser's storage for this origin. */
  profile() {
    try {
      const saved = JSON.parse(this._storage.getItem(SecondRuntime.PROFILE_KEY) || "null");
      return isObj(saved) && typeof saved.baseUrl === "string" ? saved : null;
    } catch { return null; }
  }

  /**
   * Save a BYOK profile: { apiKey, baseUrl?, model?, provider? }. A recognised
   * key picks its provider's router and default model unless they are given.
   */
  saveProfile({ apiKey = "", baseUrl = "", model = "", provider = "" } = {}) {
    const key = String(apiKey).trim();
    const preset = PROVIDERS.find((p) => p.id === provider) || providerForKey(key);
    const router = stripSlash(String(baseUrl).trim() || (preset ? preset.baseUrl : ""));
    if (!router) throw new RuntimeError("SETUP_REQUIRED", "Choose a provider or enter the router's base URL.");
    if (!/^https:\/\//i.test(router) && !isLoopback(router)) throw new RuntimeError("SETUP_REQUIRED", "The router address must start with https://.");
    const matching = PROVIDERS.find((p) => stripSlash(p.baseUrl) === router) || null;
    const profile = { provider: matching ? matching.id : "custom", name: matching ? matching.name : originOf(router), baseUrl: router, model: String(model).trim() || (matching ? matching.model : ""), apiKey: key };
    this._storage.setItem(SecondRuntime.PROFILE_KEY, JSON.stringify(profile));
    this._router = null;
    this._emit("router", { router: this.router().describe() });
    return this.router().describe();
  }

  /** Delete the saved profile and go back to the site's default router. [§4 "The user MUST be able to delete stored profiles"] */
  deleteProfile() {
    this._storage.removeItem(SecondRuntime.PROFILE_KEY);
    this._router = null;
    this._emit("router", { router: this.router().describe() });
  }

  /** The active router: one set by the page, else the visitor's profile, else the site default. */
  router() {
    if (this._router) return this._router;
    const profile = this.profile();
    if (profile) {
      this._router = new ChatCompletionsRouter({ baseUrl: profile.baseUrl, apiKey: profile.apiKey, model: profile.model, name: profile.name, fetchImpl: this._fetch });
      return this._router;
    }
    const meta = isObj(this.manifest && this.manifest.llm_router) ? this.manifest.llm_router : {};
    const base = typeof meta.base_url === "string" ? meta.base_url : "";
    if (/^https?:\/\//i.test(base) || base.startsWith("/")) {
      const url = base.startsWith("/") ? new URL(base, `${this.siteBase}/`).href : base;
      this._router = new ChatCompletionsRouter({ baseUrl: url, model: meta.model || "", name: "Site default", fetchImpl: this._fetch });
    } else if (this._demoRouter) this._router = this._demoRouter;
    else this._router = new ChatCompletionsRouter({ baseUrl: "", fetchImpl: this._fetch });
    return this._router;
  }

  setRouter(router) {
    this._router = router || null;
    this._emit("router", { router: this.router().describe() });
  }

  /* ---------- a visitor turn ---------- */

  get busy() {
    return this._turn !== null;
  }

  /** Stop the turn that is running, if any. */
  stop() {
    if (this._turn) this._turn.controller.abort();
  }

  /** Forget the conversation so far. */
  resetConversation() {
    this._history = [];
  }

  /**
   * Run one visitor message through the site's front agent and return its
   * answer. Errors are returned as { ok: false, error }, never thrown, so a
   * page always has something true to show. [§5 "Fail closed"]
   */
  async run(text, options = {}) {
    return this._runTurn(this.home, text, { remember: true, ...options });
  }

  /**
   * Load a peer network by URL (after consent) and run its front agent with a
   * request, on this page's router. This is the same path an agent's peer tool
   * takes. [§3.2]
   */
  async runPeer(url, text, options = {}) {
    const turn = this._startTurn(text);
    try {
      const peer = await this._loadPeer(url, { purpose: options.purpose || "run its published agent network here", preview: text, userChosen: true });
      const answer = await this._invokeAgent(peer, peer.front, { request: text }, { depth: 0, chain: [peer.key], context: {} });
      return this._endTurn(turn, { ok: true, text: [answer, ...turn.presented].filter(Boolean).join("\n\n"), network: peer.name });
    } catch (error) {
      return this._endTurn(turn, this._failure(error));
    }
  }

  async _runTurn(network, text, { remember }) {
    const turn = this._startTurn(text);
    try {
      const history = remember ? this._history.slice(-this.limits.historyMessages) : [];
      const answer = await this._invokeAgent(network, network.front, { request: String(text) }, { depth: 0, chain: [network.key], context: this._private, history, top: true });
      if (remember) {
        this._history.push({ role: "user", content: String(text) }, { role: "assistant", content: answer });
        this._history = this._history.slice(-this.limits.historyMessages); // [§3.1 "bounded conversation history"]
      }
      return this._endTurn(turn, { ok: true, text: [answer, ...turn.presented].filter(Boolean).join("\n\n"), network: network.name });
    } catch (error) {
      return this._endTurn(turn, this._failure(error));
    }
  }

  _startTurn(text) {
    if (this._turn) throw new RuntimeError("BUSY", "A message is still being answered.");
    const turn = { id: uid("turn"), started: Date.now(), waited: 0, invocations: 0, remoteCalls: 0, unknown: new Set(), presented: [], controller: new AbortController() };
    this._turn = turn;
    this._emit("turn", { phase: "start", text: String(text), router: this.router().describe() });
    return turn;
  }

  _endTurn(turn, result) {
    this._emit("turn", { phase: "end", ok: result.ok, text: result.text || "", error: result.error || null, elapsedMs: Date.now() - turn.started - turn.waited });
    this._turn = null;
    return result;
  }

  _failure(error) {
    const aborted = error && (error.name === "AbortError" || error.code === "ABORTED");
    const code = aborted ? "STOPPED" : (error && error.code) || "ERROR";
    const message = aborted ? "Stopped." : (error && error.message) || String(error);
    this._emit("note", { level: "error", code, message });
    return { ok: false, error: { code, message } };
  }

  /** Stop when a limit is reached. Time a question waits for the visitor is not counted. */
  _checkBudget() {
    const turn = this._turn;
    if (!turn) return;
    if (turn.controller.signal.aborted) throw new RuntimeError("ABORTED", "Stopped.");
    if (Date.now() - turn.started - turn.waited > this.limits.maxElapsedMs) {
      throw new RuntimeError("BUDGET_EXCEEDED", `Stopped: this request ran longer than ${Math.round(this.limits.maxElapsedMs / 1000)} seconds.`);
    }
  }

  /** Ask the visitor something, without the wait counting against the time limit. */
  async _ask(kind, payload, fallback) {
    const turn = this._turn;
    const started = Date.now();
    const asker = this.host && typeof this.host[kind] === "function" ? this.host[kind] : null;
    this._emit("question", { phase: "asked", kind, ...payload.public });
    let answer = fallback;
    try {
      if (asker) answer = await asker(payload.detail);
    } catch { answer = fallback; }
    if (turn) turn.waited += Date.now() - started;
    this._emit("question", { phase: "answered", kind, answer: answer === true ? "yes" : answer === false ? "no" : String(answer), ...payload.public });
    return answer;
  }

  /* ---------- running an agent [§3.1 "Run the agent loop"] ---------- */

  async _invokeAgent(network, agentName, args, frame) {
    const turn = this._turn;
    this._checkBudget();
    if (frame.depth > this.limits.maxDepth) throw new RuntimeError("COMPOSITION_DEPTH", `Stopped: agents are nested more than ${this.limits.maxDepth} deep.`);
    if (turn && (turn.invocations += 1) > this.limits.maxInvocations) throw new RuntimeError("BUDGET_EXCEEDED", `Stopped: more than ${this.limits.maxInvocations} agent invocations for one message.`);
    const spec = specFor(network.config, agentName);
    if (!spec) throw new RuntimeError("INVALID_NETWORK", `Agent '${agentName}' is not in network '${network.name}'.`);

    const { tools, map, unavailable } = await this._toolsFor(network, spec, frame);
    const notes = [];
    if (unavailable.length) {
      // [§2.1] "fail closed and report unavailable capabilities clearly"
      notes.push(`Runtime note: these tools are named in this network but are not available in this session, so do not call or promise them: ${unavailable.map((u) => `${u.name} (${u.reason})`).join("; ")}.`);
      this._emit("note", { level: "warn", code: "UNAVAILABLE_CAPABILITY", agent: agentName, network: network.name, items: unavailable, message: `Not available here: ${unavailable.map((u) => `${u.name} — ${u.reason}`).join("; ")}` });
    }
    const system = [String(spec.instructions || "").trim() || "You are a helpful agent.", ...notes].join("\n\n");
    const request = typeof args.request === "string" && Object.keys(args).length === 1 ? args.request : JSON.stringify(args);
    const messages = [{ role: "system", content: system }, ...(frame.history || []), { role: "user", content: request }];
    const router = this.router();
    const cap = Number.isFinite(spec.max_steps) && spec.max_steps > 0 ? spec.max_steps : this.limits.maxSteps;
    const maxSteps = Math.max(1, Math.min(cap, this.limits.maxSteps * 2));
    const hint = isObj(spec.llm_config) && typeof spec.llm_config.model_name === "string" ? spec.llm_config.model_name : "";
    // [§2.1 "Model settings"] the network's model is a hint; the active router's model wins.
    const model = router.model || hint;

    this._emit("agent", { phase: "start", agent: agentName, network: network.name, origin: network.origin, home: network.home, depth: frame.depth, tools: tools.map((t) => t.function.name) });
    for (let step = 0; step < maxSteps; step += 1) {
      this._checkBudget();
      this._emit("model", { phase: "request", agent: agentName, network: network.name, step, router: router.describe(), model, messages: clone(messages), tools: tools.map((t) => t.function.name) });
      const reply = await router.complete({
        model, messages, tools, signal: turn ? turn.controller.signal : undefined,
        meta: { agent: agentName, network: network.name, home: network.home, step, maxSteps, top: Boolean(frame.top) },
        onDelta: frame.top ? (piece) => this._emit("delta", { agent: agentName, text: piece }) : undefined,
      });
      this._emit("model", { phase: "response", agent: agentName, network: network.name, step, text: reply.text || "", toolCalls: (reply.toolCalls || []).map((c) => ({ name: c.name, argumentsText: clip(c.argumentsText, 2000) })), usage: reply.usage || null });
      const calls = reply.toolCalls || [];
      if (!calls.length) {
        this._emit("agent", { phase: "end", agent: agentName, network: network.name, depth: frame.depth, steps: step + 1 });
        return reply.text || "";
      }
      messages.push({ role: "assistant", content: reply.text || null, tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.argumentsText || "{}" } })) });
      for (const call of calls) {
        const content = await this._dispatch(network, spec, call, map, frame);
        messages.push({ role: "tool", tool_call_id: call.id, content });
      }
    }
    throw new RuntimeError("STEP_LIMIT", `Agent '${agentName}' used all ${maxSteps} of its steps on tool calls and gave no answer.`);
  }

  /** Turn an agent's tools list into model-visible function schemas. */
  async _toolsFor(network, spec, frame) {
    const tools = [];
    const map = new Map();
    const unavailable = [];
    const add = (name, description, parameters, target) => {
      let unique = name;
      for (let n = 2; map.has(unique); n += 1) unique = `${name.slice(0, 56)}_${n}`;
      map.set(unique, target);
      tools.push({ type: "function", function: { name: unique, description: clip(description, 1000), parameters: parameters || DEFAULT_PARAMETERS } });
    };
    for (const ref of Array.isArray(spec.tools) ? spec.tools : []) {
      const kind = classifyTool(network.config, ref, network.links);
      if (kind === "agent") {
        const child = specFor(network.config, ref);
        const fn = isObj(child.function) ? child.function : {};
        add(toolName(ref), fn.description || ref, isObj(fn.parameters) ? fn.parameters : DEFAULT_PARAMETERS, { kind, ref });
      } else if (kind === "action") {
        const name = actionNameOf(ref) || ref;
        const action = network.home ? this._actions.get(name) : null;
        if (!action) {
          unavailable.push({ name: String(ref), reason: network.home ? "the page registered no such action" : `a page action of ${network.origin}; it runs only on that site` });
          continue;
        }
        const effect = action.effect === "read" ? "Reads only." : action.effect === "write" ? "Changes this page; the visitor sees it first and can undo it." : "Irreversible: the browser asks the visitor to confirm before it runs, so do not ask them yourself.";
        add(toolName(ref), `${action.description} ${effect}`, action.parameters, { kind, ref, action });
      } else if (kind === "remote" || kind === "link") {
        const address = kind === "link" ? ((network.home && this._userLinks[ref]) || network.links[ref] || null) : ref;
        let where = null;
        try { where = address ? peerOf(address, network.base) : null; } catch { where = null; }
        if (address && !where) { unavailable.push({ name: String(ref), reason: "not a network address" }); continue; }
        const label = network.labels[ref] || network.labels[address] || (where ? where.name : ref);
        const place = where ? ` at ${where.origin}` : " (not linked to a site yet)";
        add(toolName(kind === "link" ? ref : `ask_${where.name}`), `Hand off to the ${label} agent network${place}. Provide a natural-language request. The visitor is asked before the other site is contacted.`, DEFAULT_PARAMETERS, { kind: "remote", ref, address, slot: kind === "link" ? ref : null });
      } else if (kind === "mcp") {
        const url = isObj(ref) ? ref.url : ref;
        const listed = await this._mcpTools(network, url, isObj(ref) && Array.isArray(ref.tools) ? ref.tools : null).catch((error) => ({ error }));
        if (listed.error) {
          if (listed.error.name === "AbortError" || listed.error.code === "ABORTED") throw listed.error;
          unavailable.push({ name: String(url), reason: listed.error.code === "CONSENT_DECLINED" ? "the visitor declined the MCP server" : listed.error.message });
          continue;
        }
        for (const tool of listed.tools) {
          add(toolName(tool.name), tool.description || tool.name, isObj(tool.inputSchema) ? tool.inputSchema : { type: "object", properties: {} }, { kind: "mcp", url: listed.url, tool: tool.name });
        }
      } else if (kind === "toolbox") {
        unavailable.push({ name: String(ref), reason: "a toolbox tool of another runtime" });
      } else if (kind === "coded") {
        unavailable.push({ name: String(ref), reason: "publisher code, which this runtime does not execute" });
      }
    }
    // [§7] A network that uses the CRUSE extension gets render_cruse, shown here as text.
    if (isObj(network.config.cruse) || /render_cruse/.test(String(spec.instructions || ""))) {
      add("render_cruse", "Show the visitor a table, a list of choices, the questions of a form, a set of facts, a chart's numbers or a short report. This runtime shows them as text under your answer.", CRUSE_PARAMETERS, { kind: "cruse" });
    }
    return { tools, map, unavailable };
  }

  /** Run one tool call and return the text the model reads. It never throws: a failure is a result. */
  async _dispatch(network, callerSpec, call, map, frame) {
    const target = map.get(call.name);
    const started = Date.now();
    let args = {};
    let status = "succeeded";
    let content = "";
    try {
      if (!target) throw new RuntimeError("UNKNOWN_TOOL", `unknown tool '${call.name}'. It is not one of this agent's tools.`);
      try { args = JSON.parse(call.argumentsText || "{}"); } catch { throw new RuntimeError("BAD_ARGUMENTS", "the arguments were not valid JSON, so nothing ran."); }
      if (!isObj(args)) throw new RuntimeError("BAD_ARGUMENTS", "the arguments must be a JSON object, so nothing ran.");
      this._emit("tool", { phase: "call", kind: target.kind, name: call.name, agent: callerSpec.name, network: network.name, args: clone(args) });
      if (target.kind === "agent") {
        // A repeat call is fine; an agent inside its own call chain is a cycle. [§3.1]
        const running = [...(frame.agents || []), `${network.key}::${callerSpec.name}`];
        if (running.includes(`${network.key}::${target.ref}`)) throw new RuntimeError("COMPOSITION_CYCLE", `composition cycle: '${target.ref}' is already running further up this call chain.`);
        content = await this._invokeAgent(network, target.ref, args, { ...frame, depth: frame.depth + 1, agents: running, history: [], top: false });
      } else if (target.kind === "action") {
        ({ status, content } = await this._runAction(target.action, args, frame));
      } else if (target.kind === "remote") {
        content = await this._callPeer(network, callerSpec, target, args, frame);
      } else if (target.kind === "cruse") {
        const shown = presentationToMarkdown(args);
        if (!shown.shown) throw new RuntimeError("BAD_ARGUMENTS", "no component could be shown as text. Answer in Markdown instead.");
        if (this._turn) this._turn.presented.push(shown.markdown);
        content = `Shown to the visitor as text (${shown.shown} component${shown.shown === 1 ? "" : "s"}${shown.skipped ? `, ${shown.skipped} left out` : ""}). Do not repeat it; finish with a short answer.`;
      } else if (target.kind === "mcp") {
        content = await this._callMcp(network, target, args);
        if (content.startsWith("MCP tool error")) status = "failed";
      }
    } catch (error) {
      if (error && (error.name === "AbortError" || error.code === "ABORTED")) throw error;
      // A spent budget ends the whole request; every other failure is reported to the calling agent. [§5 "Fail closed"]
      if (error && error.code === "BUDGET_EXCEEDED") throw error;
      status = error && error.code === "CONSENT_DECLINED" ? "declined" : "failed";
      const message = (error && error.message) || String(error);
      content = status === "declined" ? message : `Error from tool: ${message}`;
      this._emit("note", { level: status === "declined" ? "info" : "error", code: (error && error.code) || "TOOL_ERROR", message, agent: callerSpec.name });
    }
    this._emit("tool", { phase: "result", kind: target ? target.kind : "unknown", name: call.name, agent: callerSpec.name, network: network.name, status, ms: Date.now() - started, summary: clip(content, 400) });
    return content;
  }

  /**
   * Run a site action. The runtime validates the arguments, shows the visitor
   * the destination and arguments before a write, and asks before an
   * irreversible action. The model cannot change any of that. [§3.1, §5 "User-owned writes"]
   */
  async _runAction(action, args, frame) {
    const tool = `website_${action.name}`;
    const problems = validateArgs(action.parameters, args);
    if (problems.length) return { status: "failed", content: `Error from tool: invalid arguments for ${tool}: ${problems.slice(0, 4).join("; ")}. Nothing ran.` };
    const proposal = { id: uid("req"), action: action.name, tool, effect: action.effect, origin: this.home.origin, destination: `${this.home.origin} (this page)`, arguments: clone(args), summary: action.summarize ? String(action.summarize(args)) : "" };
    const turn = this._turn;
    const fingerprint = `${action.name}:${JSON.stringify(args)}`;
    if (turn && turn.unknown.has(fingerprint)) {
      // [§3.1] never repeat a write whose outcome is unknown.
      return { status: "failed", content: `Error from tool: ${tool} was not repeated, because the outcome of the same call is unknown. Ask the visitor to check the page.` };
    }
    // A read changes nothing, so only writes and irreversible actions are shown as proposals. [§3.1]
    if (action.effect !== "read") this._emit("proposal", { proposal });
    if (action.effect === "irreversible") {
      const approved = await this._ask("confirm", { detail: proposal, public: { action: action.name, effect: action.effect, request: proposal.id } }, false);
      if (approved !== true) return { status: "declined", content: `The user declined: ${tool} was not run and nothing changed. Do not retry unless they ask again.` };
    } else if (action.effect === "write" && this.host && typeof this.host.announce === "function") {
      try { await this.host.announce(proposal); } catch { /* showing is best effort; the trace event above always fires */ }
    }
    this._checkBudget();
    let timer;
    try {
      const result = await Promise.race([
        Promise.resolve().then(() => action.handler(args, { private: frame.context, proposal, signal: turn ? turn.controller.signal : undefined })),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new RuntimeError("TIMEOUT", `no answer within ${Math.round(action.timeoutMs / 1000)} seconds`)), action.timeoutMs); }),
      ]);
      if (isObj(result) && result.ok === false) {
        return { status: "refused", content: JSON.stringify({ status: "refused", reason: String(result.reason || "The site refused this request."), note: "Nothing changed." }) };
      }
      const envelope = { status: "succeeded", result: result === undefined ? null : result };
      if (action.effect !== "read") {
        envelope.receipt = { request: proposal.id, action: action.name, effect: action.effect, origin: proposal.origin, at: new Date().toISOString() };
        this._emit("receipt", { receipt: envelope.receipt, arguments: clone(args) });
      }
      return { status: "succeeded", content: JSON.stringify(envelope) };
    } catch (error) {
      const why = (error && error.message) || String(error);
      if (action.effect === "read") return { status: "failed", content: `Error from tool: ${tool} could not read: ${why}.` };
      if (turn) turn.unknown.add(fingerprint);
      // [§3.1 "Report outcomes accurately"] a failure after a write began has an unknown outcome.
      return { status: "unknown", content: JSON.stringify({ status: "unknown", note: `${tool} started but did not confirm (${why}). It may or may not have happened. Do not retry; ask the visitor to check the page.` }) };
    } finally {
      clearTimeout(timer);
    }
  }

  /* ---------- peers [§3.2] ---------- */

  /** Check the origin policy and ask the visitor before a third-party origin is contacted. [§3.2 "Consent", §5] */
  async _approve(origin, request) {
    if (origin === this.home.origin && request.sameSite) return;
    // The site's own origin and a site the visitor picked themselves need no listing; everything else must be in the manifest's peer policy.
    if (!request.userChosen && origin !== this.home.origin && !manifestAllowsPeer(this.manifest, origin)) {
      throw new RuntimeError("ORIGIN_DENIED", `${origin} is not an origin this site's manifest allows its agents to contact, so nothing was sent.`);
    }
    if (this._consent.get(origin) === true) {
      this._emit("contact", { origin, purpose: request.purpose, consent: "remembered for this page" });
      return;
    }
    const detail = { kind: request.kind || "peer", origin, url: request.url || "", purpose: request.purpose || "", preview: clip(request.preview || "", 280), network: request.network || "", changed: Boolean(request.changed), digest: request.digest || "" };
    const answer = await this._ask("consent", { detail, public: { origin, purpose: detail.purpose, contact: detail.kind } }, "decline");
    if (answer === "always") this._consent.set(origin, true);
    if (answer !== "allow" && answer !== "always") {
      throw new RuntimeError("CONSENT_DECLINED", `The user declined: ${origin} was not contacted and nothing was sent.`);
    }
    this._emit("contact", { origin, purpose: request.purpose, consent: answer });
  }

  /** Fetch, validate and pin a peer network. Nothing of the visitor's goes with these requests. */
  async _loadPeer(ref, request = {}, base = this.siteBase) {
    const peer = peerOf(ref, base);
    if (!/^https:$/i.test(new URL(peer.url).protocol) && !isLoopback(peer.url)) {
      throw new RuntimeError("ORIGIN_DENIED", `${peer.url} is not https, so it was not contacted.`);
    }
    const sameSite = peer.base === this.siteBase;
    const cached = this._peers.get(peer.key);
    // A network already loaded on this page is run from memory: no origin is contacted again.
    if (cached) return cached;
    // Files the visitor just had this page read with inspect() are reused, again without a new contact.
    const fetched = request.userChosen ? this._fetched.get(peer.key) : null;
    if (!fetched) await this._approve(peer.origin, { ...request, url: peer.url, network: peer.name, sameSite });
    const manifest = fetched ? fetched.manifest : await this._getJson(`${peer.base}/agent-manifest.json`, "the peer's agent-manifest.json", { thirdParty: !sameSite });
    const list = isObj(manifest) && Array.isArray(manifest.networks) ? manifest.networks : [];
    // [§3.2 "Published network resolution"] an exact name match, or fail.
    const entry = list.find((n) => isObj(n) && n.name === peer.name);
    if (!entry) {
      throw new RuntimeError("NETWORK_NOT_FOUND", `${peer.base} publishes no network named '${peer.name}'${list.length ? ` (it publishes: ${list.map((n) => n && n.name).filter(Boolean).join(", ")})` : ""}.`);
    }
    if (typeof entry.hocon !== "string" || !entry.hocon) throw new RuntimeError("INVALID_MANIFEST", `The peer's manifest gives no file for '${peer.name}'.`);
    const url = resolveArtifactUrl(peer.base, entry.hocon);
    if (!fetched && originOf(url) !== peer.origin) await this._approve(originOf(url), { ...request, url, network: peer.name, purpose: `read the network file that ${peer.origin} points to` });
    const text = fetched ? fetched.text : await this._getText(url, "the peer's network definition", { thirdParty: !sameSite });
    let compiled;
    try {
      compiled = await this._compile({ text, entry, base: peer.base, url, home: false });
    } catch (error) {
      // [§3.3] A name the file does not define may be bound in the publisher's links.json.
      const onlyUnbound = error.code === "INVALID_NETWORK" && error.detail && error.detail.errors.every((e) => e.code === "MISSING_REFERENCE");
      const links = onlyUnbound ? await this._publishedLinks(peer.base, entry.name, !sameSite) : {};
      if (!Object.keys(links).length) throw error;
      compiled = await this._compile({ text, entry, base: peer.base, url, links, home: false });
    }
    compiled.peerUrl = peer.url;
    compiled.manifest = manifest;
    // A network the visitor picked may use tool servers and sibling networks of its own origin, after consent.
    compiled.userChosen = Boolean(request.userChosen);
    // [§7 "Versioning integrity"] pin the network; a change since the last approval asks again.
    const pins = this._pins();
    const known = pins[peer.key];
    if (known && known !== compiled.digest) {
      this._consent.delete(peer.origin);
      await this._approve(peer.origin, { ...request, url: peer.url, network: peer.name, changed: true, digest: compiled.digest, purpose: "run its agent network, which has changed since you last approved it" });
    }
    compiled.pin = { known: Boolean(known), changed: Boolean(known && known !== compiled.digest) };
    pins[peer.key] = compiled.digest;
    this._savePins(pins);
    this._peers.set(peer.key, compiled);
    this._emit("peer", { url: peer.url, origin: peer.origin, network: peer.name, front: compiled.front, digest: compiled.digest, pin: compiled.pin, agents: compiled.inventory.agents });
    return compiled;
  }

  /** The peer links a site publishes for one network in links.json; {} when there is no such file. [§3.3] */
  async _publishedLinks(base, name, thirdParty) {
    try {
      const file = await this._getJson(`${base}/links.json`, "links.json", { thirdParty });
      const links = isObj(file) && isObj(file.networks) && isObj(file.networks[name]) ? file.networks[name] : {};
      const out = {};
      for (const [slot, url] of Object.entries(links)) if (typeof url === "string" && url) out[slot] = url;
      return out;
    } catch { return {}; }
  }

  /**
   * Read a site's public agent files after consent, without running anything.
   * `input` may be a network URL, a site folder, agent-manifest.json or a
   * network file. Returns the manifest, the chosen entry and the network text
   * as published, so a page can inspect a network even when it is not valid.
   */
  async inspect(input, request = {}) {
    let target;
    try { target = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(String(input).trim()) ? String(input).trim() : `https://${String(input).trim()}`); } catch { throw new RuntimeError("BAD_REFERENCE", "That is not a web address."); }
    target.hash = "";
    target.search = "";
    if (target.protocol !== "https:" && !(target.protocol === "http:" && isLoopback(target.href))) throw new RuntimeError("ORIGIN_DENIED", "Only https addresses can be read (http works for this computer only).");
    const folderOf = (u) => stripSlash(new URL("./", u).href);
    const candidates = [];
    if (/\/agent-manifest\.json$/i.test(target.pathname)) candidates.push({ base: folderOf(target), name: null });
    else if (/\.(json|hocon)$/i.test(target.pathname)) candidates.push({ base: folderOf(target), name: null, file: target.href });
    else if (target.pathname.endsWith("/")) candidates.push({ base: stripSlash(target.href), name: null });
    else {
      const peer = peerOf(target.href, target.origin);
      candidates.push({ base: peer.base, name: peer.name }, { base: stripSlash(target.href), name: null });
    }
    const sameSite = candidates[0].base === this.siteBase;
    const thirdParty = target.origin !== this.home.origin;
    await this._approve(target.origin, { userChosen: true, url: target.href, purpose: request.purpose || "read its public agent files (agent-manifest.json and the network file)", sameSite });
    let failure = null;
    for (const candidate of candidates) {
      let manifest;
      try { manifest = await this._getJson(`${candidate.base}/agent-manifest.json`, "agent-manifest.json", { thirdParty }); } catch (error) { failure = failure || error; continue; }
      const networks = (isObj(manifest) && Array.isArray(manifest.networks) ? manifest.networks : []).filter(isObj);
      let entry = networks[0] || null;
      if (candidate.name) entry = networks.find((n) => n.name === candidate.name) || null;
      else if (candidate.file) entry = networks.find((n) => typeof n.hocon === "string" && resolveArtifactUrl(candidate.base, n.hocon) === candidate.file) || entry;
      if (candidate.name && !entry) {
        failure = new RuntimeError("NETWORK_NOT_FOUND", `${candidate.base} publishes no network named '${candidate.name}'${networks.length ? ` (it publishes: ${networks.map((n) => n.name).join(", ")})` : ""}.`);
        continue;
      }
      const found = { base: candidate.base, origin: target.origin, manifest, networks: networks.map((n) => n.name), entry, name: entry ? entry.name : null, url: entry ? `${candidate.base}/${entry.name}` : null, fileUrl: null, text: null, fileError: null, links: {} };
      if (entry) found.links = await this._publishedLinks(candidate.base, entry.name, thirdParty);
      if (entry && typeof entry.hocon === "string" && entry.hocon) {
        found.fileUrl = resolveArtifactUrl(candidate.base, entry.hocon);
        try {
          if (originOf(found.fileUrl) !== target.origin) await this._approve(originOf(found.fileUrl), { userChosen: true, url: found.fileUrl, purpose: `read the network file that ${target.origin} points to` });
          found.text = await this._getText(found.fileUrl, "the network definition", { thirdParty });
          this._fetched.set(`${candidate.base}::${entry.name}`, { manifest, text: found.text });
        } catch (error) {
          if (error.code === "CONSENT_DECLINED") throw error;
          found.fileError = error.message;
        }
      }
      this._emit("inspect", { origin: target.origin, base: found.base, network: found.name });
      return found;
    }
    throw failure || new RuntimeError("FETCH_FAILED", "No agent-manifest.json was found at that address.");
  }

  _pins() {
    try { const pins = JSON.parse(this._storage.getItem(SecondRuntime.PINS_KEY) || "{}"); return isObj(pins) ? pins : {}; } catch { return {}; }
  }

  _savePins(pins) {
    try { this._storage.setItem(SecondRuntime.PINS_KEY, JSON.stringify(pins)); } catch { /* pins are best effort */ }
  }

  /** Forget every pinned peer network. */
  clearPins() {
    this._storage.removeItem(SecondRuntime.PINS_KEY);
    this._peers.clear();
    this._fetched.clear();
  }

  /** An agent's peer tool: run another site's network here, on this page's router. */
  async _callPeer(network, callerSpec, target, args, frame) {
    const turn = this._turn;
    if (!target.address) throw new RuntimeError("LINK_UNBOUND", `the link '${target.slot}' is not bound to a site yet. Ask the visitor to choose one.`);
    if (turn && (turn.remoteCalls += 1) > this.limits.maxRemoteCalls) throw new RuntimeError("REMOTE_LIMIT", `not called: this message already made ${this.limits.maxRemoteCalls} calls to other sites, which is the limit.`);
    const request = typeof args.request === "string" ? args.request : JSON.stringify(args);
    const where = peerOf(target.address, network.base);
    // [§3.2 "Per hop policy"] a network already in this chain is a cycle.
    if (frame.chain.includes(where.key)) throw new RuntimeError("COMPOSITION_CYCLE", `composition cycle: ${[...frame.chain, where.key].map((k) => k.split("::")[1]).join(" -> ")}.`);
    if (frame.chain.length >= this.limits.maxDepth) throw new RuntimeError("COMPOSITION_DEPTH", `networks are nested more than ${this.limits.maxDepth} deep.`);
    const peer = await this._loadPeer(target.address, { purpose: `ask its '${where.name}' agents on your behalf`, preview: request, userChosen: Boolean(target.slot && network.home && this._userLinks[target.slot]) || (Boolean(network.userChosen) && where.origin === network.origin) }, network.base);
    // [§5] Private context crosses only by a named rule of the calling agent; the request text is ordinary input.
    const passed = filterPrivate(frame.context, ruleOf(callerSpec, "to_downstream"));
    this._emit("private", { direction: "to peer", origin: peer.origin, fields: Object.keys(passed) });
    const context = { ...passed };
    const answer = await this._invokeAgent(peer, peer.front, { request }, { depth: frame.depth + 1, chain: [...frame.chain, peer.key], context, history: [], top: false });
    const back = filterPrivate(filterPrivate(context, ruleOf(specFor(peer.config, peer.front), "to_upstream")), ruleOf(callerSpec, "from_downstream"));
    for (const [key, value] of Object.entries(back)) frame.context[key] = value;
    if (Object.keys(back).length) this._emit("private", { direction: "from peer", origin: peer.origin, fields: Object.keys(back) });
    return answer || "(The other site's agent gave an empty answer.)";
  }

  /* ---------- MCP [§3.1, §5] ---------- */

  async _mcpTools(network, url, only) {
    const address = new URL(url, `${network.base}/`).href;
    let entry = this._mcp.get(address);
    if (!entry) {
      const origin = originOf(address);
      const sameSite = origin === this.home.origin;
      const userChosen = Boolean(network.userChosen) && origin === network.origin;
      await this._approve(origin, { kind: "mcp", url: address, purpose: "list the tools of this MCP server", sameSite, userChosen });
      const client = new McpClient(address, this._fetch);
      const tools = await client.listTools();
      entry = { client, tools, origin, sameSite, userChosen };
      this._mcp.set(address, entry);
      this._emit("mcp", { url: address, origin, tools: tools.map((t) => t.name) });
    }
    return { url: address, tools: entry.tools.filter((t) => !only || only.includes(t.name)) };
  }

  async _callMcp(network, target, args) {
    const turn = this._turn;
    const entry = this._mcp.get(target.url);
    if (!entry) throw new RuntimeError("MCP_ERROR", "the MCP server was not connected.");
    if (turn && (turn.remoteCalls += 1) > this.limits.maxRemoteCalls) throw new RuntimeError("REMOTE_LIMIT", `not called: this message already made ${this.limits.maxRemoteCalls} calls to other sites, which is the limit.`);
    await this._approve(entry.origin, { kind: "mcp", url: target.url, purpose: `call its tool '${target.tool}'`, preview: JSON.stringify(args), sameSite: entry.sameSite, userChosen: entry.userChosen });
    return entry.client.callTool(target.tool, args);
  }

  /* ---------- a description of what is loaded, for a page to show ---------- */

  describe() {
    const home = this.home;
    return {
      runtime: { name: "Second Runtime", version: VERSION, profile: PROFILE },
      site: this.siteBase,
      network: home ? { name: home.name, front: home.front, url: `${home.base}/${home.name}`, digest: home.digest, description: home.description, agents: home.inventory.agents, peers: home.inventory.peers, links: home.inventory.links, mcps: home.inventory.mcps } : null,
      actions: this.actions(),
      router: this.router().describe(),
      limits: { ...this.limits },
      privateFields: this.privateFields(),
    };
  }
}

export default SecondRuntime;
