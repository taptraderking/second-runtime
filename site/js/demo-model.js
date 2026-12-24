// Scripted models: stand-ins for an LLM that run in the page, with no key.
//
// They implement the runtime's router interface (complete -> text or tool calls),
// so everything else is the real thing: the published network is loaded and
// validated, agents hand off to each other, site actions run with their effects,
// the page asks before an irreversible action, and limits apply.
//
//   createDemoModel()  answers for this site's own three agents by simple rules.
//   createProbeModel() walks any network once: each agent calls each of its
//                      tools one time, then answers. Used by the portability probe.
//
// Neither understands language. The demo model's answers are templates filled
// with tool results, and the page says so wherever it is used.

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (name, args = {}) => ({ calls: [{ name, args }] });
const say = (text) => ({ text });
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;

/** Read a model request the way a policy needs it. */
function context(request) {
  const names = new Map();
  const results = [];
  let userText = "";
  let lastUser = -1;
  request.messages.forEach((message, index) => { if (message.role === "user") { userText = String(message.content || ""); lastUser = index; } });
  request.messages.forEach((message, index) => {
    if (index < lastUser) return;
    if (message.role === "assistant") for (const c of message.tool_calls || []) names.set(c.id, c.function.name);
    if (message.role === "tool") {
      const content = String(message.content || "");
      let json = null;
      try { json = JSON.parse(content); } catch { /* plain text result */ }
      results.push({ name: names.get(message.tool_call_id) || "", content, json, declined: content.startsWith("The user declined"), failed: content.startsWith("Error from tool") || content.startsWith("MCP tool error"), value: json && json.status === "succeeded" ? json.result : null, refused: json && json.status === "refused" ? json.reason : "" });
    }
  });
  const tools = (request.tools || []).map((t) => t.function.name);
  return { userText, text: userText.toLowerCase(), results, tools, got: (name) => results.find((r) => r.name === name) || null, meta: request.meta, system: String(request.messages[0] && request.messages[0].content || "") };
}

const URL_IN_TEXT = /\bhttps?:\/\/[^\s<>"')]+|\b(?:[a-z0-9-]+\.)+(?:dev|app|io|com|org|net|ai|site|top|xyz|me|co|in|de|uk)(?:\/[^\s<>"')]*)?/i;
const problem = (result) => (result.declined ? "you declined, so nothing was sent" : result.refused || result.content.replace(/^Error from tool:\s*/, "")).replace(/[.\s]+$/, "");
const listed = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);

/* ------------------------------------------------------------------ */
/* This site's agents                                                  */
/* ------------------------------------------------------------------ */

function labGuide(c) {
  const t = c.text;
  const address = (URL_IN_TEXT.exec(c.userText) || [""])[0].replace(/[.,;:!?]+$/, "");

  if (/\b(forget|erase|wipe)\b|\b(clear|delete|remove)\b.*\b(everything|all|my|saved|key|data|history)\b/.test(t)) {
    const done = c.got("website_forget_everything");
    if (!done) return call("website_forget_everything");
    if (done.declined) return say("Nothing was erased: you chose to keep it.");
    if (done.value) return say(`Done. I erased ${listed(done.value.erased)} from this browser. Nothing was stored anywhere else.`);
    return say(`I could not erase it: ${problem(done)}.`);
  }

  if (address || /\b(check|test|inspect|load|open|try)\b.*\b(corner tea|sample|example)\b/.test(t)) {
    const checked = c.got("website_check_site");
    if (!checked) return call("website_check_site", { url: address || "sample" });
    if (!checked.value) return say(`I could not check that site: ${problem(checked)}.`);
    const r = checked.value;
    const serious = r.findings.filter((f) => f.level === "block" || f.level === "loss");
    const lines = [`**${r.network}** — ${r.verdict}. ${r.summary}`, "", `It has ${plural(r.agents, "agent")} (front agent \`${r.front || "?"}\`), ${plural(r.page_actions, "page action")}, ${plural(r.partners, "partner network")} and ${plural(r.mcp_servers, "MCP server")}.`];
    if (serious.length) lines.push("", "What stands out:", ...serious.slice(0, 4).map((f) => `- ${f.title}`));
    lines.push("", "The full report is on the page now. Ask me **why** for the rule behind each finding, or say **run the probe** to execute the network once with no AI key.");
    return say(lines.join("\n"));
  }

  if (/\b(probe|smoke|dry run)\b|\brun (it|the network|this network|the site)\b/.test(t)) {
    const probed = c.got("website_run_probe");
    if (!probed) return call("website_run_probe");
    if (!probed.value) return say(`I could not run the probe: ${problem(probed)}.`);
    const p = probed.value;
    const lines = [p.completed ? `The probe ran **${p.network}** to the end on Second Runtime.` : `The probe stopped: ${p.error}`, "", `- Agents that started and answered: ${p.agents_started.join(", ") || "none"}`];
    if (p.tools_unavailable.length) lines.push(`- Not available outside its own page: ${p.tools_unavailable.join(", ")}`);
    if (p.contacts_declined) lines.push(`- ${plural(p.contacts_declined, "call")} to other sites declined by the probe, so nothing else was contacted`);
    lines.push("", "The probe uses a scripted model: it shows that the graph executes here, not how good the answers are. For that, paste a key and ask the site something.");
    return say(lines.join("\n"));
  }

  if (/\bask (it|the site|the loaded|them|that site|its agents?)\b|\btalk to (it|the site)\b|\bwhat (can|does) (it|the site|this site|the loaded site) do\b/.test(t)) {
    const asked = c.got("site_under_test");
    if (!asked) return c.tools.includes("site_under_test") ? call("site_under_test", { request: "What can you do for a visitor? Answer in two sentences." }) : say("No site is loaded yet. Give me an https address to check first.");
    if (asked.declined || asked.failed) return say(`I could not ask it: ${problem(asked)}.`);
    return say(`Its front agent answered:\n\n${asked.content}`);
  }

  if (/\b(census|how many|listed|public list|statistics|stats|most common|share)\b/.test(t)) {
    const census = c.got("website_get_census");
    if (!census) return call("website_get_census");
    if (!census.value) return say(`I could not read the census: ${problem(census)}.`);
    const v = census.value;
    const n = v.totals;
    return say([
      `On ${v.date} the challenge's public list named **${n.listed} sites**. Each one's published files were read from another origin, validated, and run once on Second Runtime with a scripted model:`,
      "",
      `- **${n.probe_completed}** ran to the end, as published (${n.runs} with nothing lost, ${n.partial} with a loss)`,
      `- **${n.blocked}** have to be refused by any runtime`,
      `- **${n.unreachable}** did not answer that day`,
      "",
      `Of the ${v.shape.analysed} analysed, ${v.shape.with_page_actions} have page actions, ${v.shape.with_partners} call a partner network, ${v.shape.with_cruse} tell their agents to use CRUSE widgets (shown as text here), ${v.shape.with_mcp} use an MCP server and ${v.shape.single_agent} are a single agent.`,
      "",
      "The table is in the Census section, and `node tools/census.mjs` reproduces it. This is not the challenge's conformance check, and it does not judge the sites.",
    ].join("\n"));
  }

  if (/\b(spec|specification|section|consent|private context|sly_data|byok|manifest|links\.json|cors|irreversible|mcp|front agent|hocon|redirect|pinning|who pays)\b|§/.test(t)) {
    const answer = c.got("spec_librarian");
    return answer ? say(answer.failed ? `The librarian could not answer: ${problem(answer)}.` : answer.content) : call("spec_librarian", { request: c.userText });
  }

  if (/\b(why|explain|finding|findings|fix|wrong|report|verdict|portable|losses|blocked|problem)\b/.test(t)) {
    const answer = c.got("portability_analyst");
    return answer ? say(answer.failed ? `The analyst could not answer: ${problem(answer)}.` : answer.content) : call("portability_analyst", { request: c.userText });
  }

  if (/\bhow (do|can|would) i\b|\bget started\b|\bscript tag\b|\bone file\b|\buse (the|this|second) runtime\b|\bagentify\b/.test(t)) {
    if (!c.got("website_show_section")) return call("website_show_section", { section: "use" });
    return say("I scrolled to **Use it**. In short:\n\n1. Write `agent-manifest.json` and your network as JSON.\n2. Copy `runtime/second-runtime.js` (and the optional chat element) next to your page.\n3. Register your page's own functions as actions, each marked read, write or irreversible.\n\nThe Corner Tea sample is a complete site in three small files.");
  }

  const state = c.got("website_get_lab_state");
  if (!state) return call("website_get_lab_state");
  if (!state.value) return say(`I could not read the page: ${problem(state)}.`);
  const s = state.value;
  const lines = [s.loaded ? `**${s.loaded.network}** is loaded: ${s.loaded.verdict}.` : "No site is loaded yet.", "", "I can:", "- **check a site** — give me its https address, or say *check the sample*", "- explain **why** a network is or isn't portable, with the rule in the spec", "- answer questions about the **spec** (consent, private context, keys, the public files…)", "- summarise the **census** of the public list", "- **forget everything** this page saved in your browser"];
  lines.push("", "*You are talking to the scripted demo model. Paste an API key above for a real one — same agents, same tools.*");
  return say(lines.join("\n"));
}

function portabilityAnalyst(c) {
  const got = c.got("website_get_report");
  if (!got) return call("website_get_report");
  if (!got.value) return say(`There is no report to explain yet: ${problem(got)}. Give the guide an https address to check.`);
  const report = got.value;
  const serious = report.findings.filter((f) => f.level === "block" || f.level === "loss");
  const named = report.findings.find((f) => c.text.includes(f.id.toLowerCase()) || c.text.includes(f.title.toLowerCase()));
  const focus = named || serious[0] || null;
  const explained = c.got("website_explain_finding");
  if (focus && !explained && c.tools.includes("website_explain_finding")) return call("website_explain_finding", { id: focus.id });
  const lines = [`**${report.network}**: ${report.verdict}. ${report.summary}`];
  if (!serious.length) lines.push("", "Nothing blocks it and nothing is lost on a second runtime.");
  for (const f of serious.slice(0, 5)) {
    lines.push("", `**${f.title}** (${f.level === "block" ? "blocks" : "loss"}, ${f.spec})`, f.detail);
    if (f.fix) lines.push(`Fix: ${f.fix}`);
  }
  if (explained && explained.value && explained.value.rule) lines.push("", `The rule, ${explained.value.rule.section}: “${explained.value.rule.quote}” ${explained.value.rule.url}`);
  const notes = report.findings.filter((f) => f.level === "note");
  if (notes.length) lines.push("", `Also noted: ${notes.map((f) => f.title).join("; ")}.`);
  return say(lines.join("\n"));
}

function specLibrarian(c) {
  const found = c.got("website_search_spec");
  if (!found) return call("website_search_spec", { query: c.userText });
  const passages = found.value ? found.value.passages : [];
  if (!passages.length) return say(`The digest on this page has no passage for that. The full specification is at ${found.value ? found.value.url : "the repository"}.`);
  return say(passages.slice(0, 3).map((p) => `**${p.section} — ${p.title}**\n“${p.quote}”\n${p.plain} ${p.url}`).join("\n\n"));
}

const POLICIES = { lab_guide: labGuide, portability_analyst: portabilityAnalyst, spec_librarian: specLibrarian };

/** An honest non-answer for agents the demo model has no rules for (another site's network). */
function stranger(c) {
  return say(`*(Demo model)* I am **${c.meta.agent}**, an agent of the **${c.meta.network}** network, running in your browser on Second Runtime with ${plural(c.tools.length, "tool")} available here. A scripted model cannot speak for another site's agents. Paste an API key under AI model settings to hear the real answer.`);
}

function wrap(reply, turn) {
  return {
    text: reply.text || "",
    toolCalls: (reply.calls || []).map((item, i) => ({ id: `demo_${turn}_${i}`, name: item.name, argumentsText: JSON.stringify(item.args || {}) })),
    usage: null,
  };
}

/**
 * The scripted model this site uses when the visitor has no key.
 *
 * :param options: { delay: milliseconds to wait per request, so the page can show the steps; policies: extra { agent: fn } }
 */
export function createDemoModel(options = {}) {
  const delay = Number.isFinite(options.delay) ? options.delay : 320;
  const policies = { ...POLICIES, ...(options.policies || {}) };
  let turn = 0;
  return {
    kind: "demo",
    model: "scripted-demo",
    describe: () => ({ kind: "demo", name: "Demo model", origin: "", model: "scripted-demo", keyed: false }),
    async complete(request) {
      if (delay) await pause(delay);
      if (request.signal && request.signal.aborted) { const error = new Error("Stopped."); error.name = "AbortError"; throw error; }
      const c = context(request);
      const policy = request.meta && request.meta.home ? policies[request.meta.agent] : null;
      const reply = (policy || stranger)(c);
      if (reply.text && request.onDelta) {
        for (const piece of reply.text.match(/[\s\S]{1,24}/g) || []) { request.onDelta(piece); await pause(delay ? 12 : 0); }
      }
      return wrap(reply, (turn += 1));
    },
  };
}

/* ------------------------------------------------------------------ */
/* The portability probe                                               */
/* ------------------------------------------------------------------ */

/** The smallest arguments a schema accepts. */
function argsFor(schema) {
  const out = {};
  if (!schema || typeof schema !== "object" || !schema.properties) return out;
  for (const key of Array.isArray(schema.required) ? schema.required : []) {
    const prop = schema.properties[key] || {};
    const type = Array.isArray(prop.type) ? prop.type[0] : prop.type;
    if (Array.isArray(prop.enum) && prop.enum.length) out[key] = prop.enum[0];
    else if (type === "integer" || type === "number") out[key] = Number.isFinite(prop.minimum) ? prop.minimum : 1;
    else if (type === "boolean") out[key] = false;
    else if (type === "array") out[key] = [];
    else if (type === "object") out[key] = argsFor(prop);
    else out[key] = key === "request" ? "Portability probe: say in one sentence what you can do." : "probe";
  }
  return out;
}

/**
 * A model that walks a network once. On an agent's first request it calls each
 * tool it was offered that it has not called before in this run, then answers.
 * It proves that the graph executes on this runtime: prompts are assembled,
 * hand-offs dispatch, unavailable tools fail closed. It says nothing about the
 * quality of a real model's answers.
 */
export function createProbeModel() {
  const called = new Set();
  let turn = 0;
  return {
    kind: "probe",
    model: "scripted-probe",
    describe: () => ({ kind: "probe", name: "Scripted probe", origin: "", model: "scripted-probe", keyed: false }),
    async complete(request) {
      const results = request.messages.filter((m) => m.role === "tool");
      const fresh = (request.tools || []).filter((t) => !called.has(t.function.name));
      if (!results.length && fresh.length) {
        for (const tool of fresh) called.add(tool.function.name);
        return wrap({ calls: fresh.map((tool) => ({ name: tool.function.name, args: argsFor(tool.function.parameters) })) }, (turn += 1));
      }
      const failed = results.filter((r) => /^(Error from tool|The user declined|MCP tool error)/.test(String(r.content))).length;
      return wrap({ text: `Probe: ${request.meta.agent} of ${request.meta.network} answered after ${plural(results.length, "tool call")}${failed ? `, ${failed} unavailable or declined` : ""}.` }, (turn += 1));
    },
  };
}
