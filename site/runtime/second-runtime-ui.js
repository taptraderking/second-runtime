/*!
 * Second Runtime UI 0.1.0 — the optional page element for second-runtime.js.
 *
 * mountAssistant(element, runtime, options) builds, inside `element`:
 *   - a chat with the site's agent network,
 *   - the model setup (bring your own key; provider, model and router address),
 *   - the two questions only the page may ask: "confirm this irreversible
 *     action?" and "contact this other site?",
 *   - a record of what the agents did, without secrets.
 *
 * It writes plain DOM with text nodes only (no innerHTML), so model output can
 * never become markup. Style it with second-runtime-ui.css or your own rules.
 *
 * The data-agent-check attributes mark the controls for the challenge's
 * automated conformance check (key, key-save, input, send).
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { PROVIDERS, providerForKey } from "./second-runtime.js";

let serial = 0;

/** Append children, skipping null and false (DOM append would print them as text). */
const put = (parent, ...list) => parent.append(...list.flat(Infinity).filter((k) => k !== null && k !== undefined && k !== false));

/** Create an element: h("button", { class: "x", type: "button" }, "Text", child). */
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

/* ------------------------------------------------------------------ */
/* A small, safe Markdown subset                                       */
/* ------------------------------------------------------------------ */

function inline(text) {
  const out = document.createDocumentFragment();
  const pattern = /(\*\*([^*]+)\*\*)|(`([^`]+)`)|(\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(\bhttps?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let last = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    if (match.index > last) out.append(text.slice(last, match.index));
    if (match[1]) out.append(h("strong", {}, match[2]));
    else if (match[3]) out.append(h("code", {}, match[4]));
    else {
      const href = match[5] ? match[7] : match[8];
      out.append(h("a", { href, target: "_blank", rel: "noopener noreferrer" }, match[5] ? match[6] : match[8]));
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.append(text.slice(last));
  return out;
}

/** Render model text: paragraphs, lists, headings, code blocks, simple tables, bold, code, links. */
export function renderMarkdown(text) {
  const root = document.createDocumentFragment();
  const lines = String(text || "").replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    if (/^```/.test(line.trim())) {
      const code = [];
      i += 1;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { code.push(lines[i]); i += 1; }
      i += 1;
      root.append(h("pre", {}, h("code", {}, code.join("\n"))));
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:|-]+\|?\s*$/.test(lines[i + 1]) && lines[i + 1].includes("-")) {
      const cells = (row) => row.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      const table = h("table", {}, h("thead", {}, h("tr", {}, cells(line).map((c) => h("th", { scope: "col" }, inline(c))))));
      const body = h("tbody");
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { body.append(h("tr", {}, cells(lines[i]).map((c) => h("td", {}, inline(c))))); i += 1; }
      table.append(body);
      root.append(h("div", { class: "sr-table" }, table));
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) { root.append(h("p", { class: "sr-h" }, h("strong", {}, inline(heading[2])))); i += 1; continue; }
    const bullet = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(line);
    if (bullet) {
      const ordered = /\d/.test(bullet[1]);
      const list = h(ordered ? "ol" : "ul");
      while (i < lines.length) {
        const item = /^\s*([-*•]|\d+[.)])\s+(.*)$/.exec(lines[i]);
        if (!item) break;
        list.append(h("li", {}, inline(item[2])));
        i += 1;
      }
      root.append(list);
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !/^```/.test(lines[i].trim()) && !/^\s*([-*•]|\d+[.)])\s+/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i])) { para.push(lines[i]); i += 1; }
    const p = h("p");
    para.forEach((piece, index) => { if (index) p.append(h("br")); p.append(inline(piece)); });
    root.append(p);
  }
  return root;
}

/* ------------------------------------------------------------------ */
/* The element                                                         */
/* ------------------------------------------------------------------ */

const EFFECT_WORDS = { read: "reads", write: "changes this page", irreversible: "cannot be undone" };
const pretty = (value) => { try { return JSON.stringify(value, null, 2); } catch { return String(value); } };
const short = (text, max = 140) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));
const describeArgs = (args) => {
  const entries = Object.entries(args || {});
  return entries.length ? entries.map(([k, v]) => `${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`).join(", ") : "no arguments";
};

/**
 * Build the assistant inside `root` and connect it to a runtime.
 *
 * options:
 *   title        heading text (default "Ask this site")
 *   greeting     first assistant message
 *   suggestions  strings offered as one-tap questions
 *   placeholder  message box hint
 *   labels       { confirm: { <action>: { title, yes, no } } } wording for irreversible actions
 *
 * Returns { send(text), say(text), element, host }.
 */
export function mountAssistant(root, runtime, options = {}) {
  const id = `sr${(serial += 1)}`;
  const state = { activity: null, live: null, liveText: "", frame: 0, pendingSteps: [] };
  const labels = options.labels || {};

  /* ---------- structure ---------- */
  const chip = h("span", { class: "sr-chip", id: `${id}-chip` });
  const keyInput = h("input", { id: `${id}-key`, class: "sr-key-input", type: "password", name: "api-key", autocomplete: "off", spellcheck: "false", placeholder: "Paste an API key to use a live model", "aria-label": "API key for a live model (it stays in this browser)", "aria-describedby": `${id}-keyhelp`, "data-agent-check": "key" });
  const keySave = h("button", { type: "submit", class: "sr-btn", "data-agent-check": "key-save" }, "Save key");
  const provider = h("select", { id: `${id}-provider`, name: "provider" },
    h("option", { value: "" }, "Detect from the key"),
    PROVIDERS.map((p) => h("option", { value: p.id }, `${p.name} — ${p.note}`)),
    h("option", { value: "custom" }, "Another OpenAI-compatible router"));
  const model = h("input", { id: `${id}-model`, type: "text", name: "model", autocomplete: "off", spellcheck: "false", placeholder: "Provider default" });
  const base = h("input", { id: `${id}-base`, type: "url", name: "router", autocomplete: "off", spellcheck: "false", placeholder: "https://…/v1" });
  const keyLink = h("a", { class: "sr-keylink", target: "_blank", rel: "noopener noreferrer", hidden: true });
  const forget = h("button", { type: "button", class: "sr-btn sr-quiet", hidden: true }, "Forget my key");
  const setupNote = h("p", { class: "sr-setup-note", role: "status" });
  const setup = h("form", { class: "sr-setup", novalidate: true, "aria-label": "AI model setup" },
    h("div", { class: "sr-keyrow" },
      h("span", { class: "sr-keylabel" }, "Model"),
      chip, keyInput, keySave),
    setupNote,
    h("details", { class: "sr-settings" },
      h("summary", {}, "AI model settings"),
      h("div", { class: "sr-fields" },
        h("label", { for: `${id}-provider` }, "Provider"), provider,
        h("label", { for: `${id}-model` }, "Model name"), model,
        h("label", { for: `${id}-base` }, "Router address"), base),
      h("p", { class: "sr-help", id: `${id}-keyhelp` }, "Your key is stored in this browser for this site only and is sent to the router you choose, nowhere else. Scripts of this page can read it, so use a key with a spending limit. ", keyLink),
      h("div", { class: "sr-row" }, h("button", { type: "submit", class: "sr-btn" }, "Save settings"), forget)));

  const log = h("div", { class: "sr-log", role: "log", "aria-live": "polite", "aria-label": "Conversation", tabindex: "0" });
  const suggest = h("div", { class: "sr-suggest", role: "group", "aria-label": "Suggested questions" });
  const input = h("textarea", { id: `${id}-input`, class: "sr-input", rows: "1", placeholder: options.placeholder || "Ask the assistant…", "aria-label": "Message to the assistant", "data-agent-check": "input" });
  const send = h("button", { type: "submit", class: "sr-btn sr-send", "data-agent-check": "send" }, "Send");
  const stop = h("button", { type: "button", class: "sr-btn sr-quiet sr-stop", hidden: true }, "Stop");
  const compose = h("form", { class: "sr-compose", "aria-label": "Send a message" }, input, send, stop);
  const traceList = h("ol", { class: "sr-trace-list" });
  const trace = h("details", { class: "sr-trace" }, h("summary", {}, "What the agents did"), h("p", { class: "sr-help" }, "Every agent call, tool call, question and contact of this page, newest last. Keys and private fields are never shown."), traceList);
  // Each question gets a dialog element of its own, added when it opens and removed when it is answered,
  // so two questions in a row are two distinct dialogs for the visitor, for assistive technology and for tests.
  let dialog = null;

  root.replaceChildren();
  root.classList.add("sr");
  root.append(
    h("div", { class: "sr-head" }, h("h2", { class: "sr-title", id: `${id}-title` }, options.title || "Ask this site")),
    setup, log, suggest, compose, trace);
  root.setAttribute("aria-labelledby", `${id}-title`);

  /* ---------- messages ---------- */
  const scroll = () => { log.scrollTop = log.scrollHeight; };
  function bubble(kind, content) {
    const el = h("div", { class: `sr-msg sr-${kind}` });
    if (kind === "bot") el.append(renderMarkdown(content));
    else el.append(String(content));
    log.append(el);
    scroll();
    return el;
  }
  function say(text) { return bubble("bot", text); }
  function note(text, level = "info") {
    const el = h("div", { class: `sr-msg sr-note sr-${level}`, role: level === "error" ? "alert" : "status" }, text);
    log.append(el);
    scroll();
    return el;
  }

  /* ---------- the model setup [§4] ---------- */
  function showRouter() {
    const info = runtime.router().describe();
    const saved = runtime.profile();
    chip.textContent = info.kind === "live" ? `${info.name}${info.model ? ` · ${info.model}` : ""}` : "Demo model · no key needed";
    chip.className = `sr-chip ${info.kind === "live" ? "sr-live" : "sr-demo"}`;
    chip.title = info.kind === "live" ? `Requests go to ${info.origin}` : "A scripted model that runs in this page. Paste a key to use a real one.";
    forget.hidden = !saved;
    keyInput.placeholder = saved ? "Key saved. Paste another to replace it" : "Paste an API key to use a live model";
    if (saved) {
      provider.value = PROVIDERS.some((p) => p.id === saved.provider) ? saved.provider : "custom";
      model.value = saved.model || "";
      base.value = saved.baseUrl || "";
    }
  }
  function showKeyLink() {
    const preset = PROVIDERS.find((p) => p.id === provider.value) || providerForKey(keyInput.value);
    keyLink.hidden = !preset;
    if (preset) { keyLink.href = preset.keyUrl; keyLink.textContent = `Get a ${preset.name} key`; }
  }
  provider.addEventListener("change", () => {
    const preset = PROVIDERS.find((p) => p.id === provider.value);
    if (preset) { base.value = preset.baseUrl; model.value = preset.model; }
    else if (provider.value === "custom") { base.value = ""; model.value = ""; base.focus(); }
    showKeyLink();
  });
  const presetAt = (url) => PROVIDERS.find((p) => p.baseUrl === String(url || "").trim().replace(/\/+$/, "")) || null;
  /** The router address and model to save: a recognised key picks its provider, unless a custom address was typed. */
  function chosenRouter(typed) {
    let baseUrl = base.value.trim();
    let modelName = model.value.trim();
    if (provider.value !== "custom") {
      const current = presetAt(baseUrl);
      const target = (typed && providerForKey(typed)) || PROVIDERS.find((p) => p.id === provider.value) || current;
      if (target && (!baseUrl || current) && (!current || current.id !== target.id)) {
        baseUrl = target.baseUrl;
        if (!modelName || PROVIDERS.some((p) => p.model === modelName)) modelName = target.model;
      }
    }
    return { baseUrl, model: modelName };
  }
  keyInput.addEventListener("input", () => {
    const preset = providerForKey(keyInput.value.trim());
    if (preset && provider.value !== "custom") {
      const picked = chosenRouter(keyInput.value.trim());
      provider.value = preset.id;
      base.value = picked.baseUrl;
      model.value = picked.model;
    }
    showKeyLink();
  });
  setup.addEventListener("submit", (event) => {
    event.preventDefault();
    const saved = runtime.profile();
    const typed = keyInput.value.trim();
    try {
      const info = runtime.saveProfile({ apiKey: typed || (saved ? saved.apiKey : ""), ...chosenRouter(typed) });
      keyInput.value = "";
      setupNote.textContent = `Saved. Messages now go to ${info.name}${info.model ? ` (${info.model})` : ""}. The key stays in this browser.`;
      setupNote.className = "sr-setup-note sr-ok";
    } catch (error) {
      setupNote.textContent = error.message;
      setupNote.className = "sr-setup-note sr-bad";
    }
    showRouter();
  });
  forget.addEventListener("click", () => {
    runtime.deleteProfile();
    keyInput.value = ""; model.value = ""; base.value = ""; provider.value = "";
    setupNote.textContent = "Key deleted from this browser. Back on the demo model.";
    setupNote.className = "sr-setup-note sr-ok";
    showRouter();
  });

  /* ---------- questions only the page may ask [§3.1, §3.2, §5] ---------- */
  function ask(build) {
    return new Promise((resolve) => {
      const previous = document.activeElement;
      const box = h("dialog", { class: "sr-dialog", "aria-labelledby": `${id}-dlg-title` });
      dialog = box;
      root.append(box);
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        box.removeEventListener("cancel", onCancel);
        box.removeEventListener("close", onClose);
        if (box.open) box.close();
        box.remove();
        if (previous && typeof previous.focus === "function") previous.focus();
        resolve(value);
      };
      const { fallback, focus } = build(done);
      const onCancel = (event) => { event.preventDefault(); done(fallback); };
      const onClose = () => done(fallback);
      box.addEventListener("cancel", onCancel);
      box.addEventListener("close", onClose);
      if (typeof box.showModal === "function") box.showModal(); else box.setAttribute("open", "");
      if (focus) focus.focus();
    });
  }
  const rows = (pairs) => h("dl", { class: "sr-facts" }, pairs.filter(([, v]) => v !== "" && v !== null && v !== undefined).map(([k, v]) => [h("dt", {}, k), h("dd", {}, String(v))]));

  const host = {
    /** Before an irreversible action: show what, where and with which arguments. Escape means No. */
    confirm(proposal) {
      const words = (labels.confirm && labels.confirm[proposal.action]) || {};
      return ask((done) => {
        const no = h("button", { type: "button", class: "sr-btn sr-quiet", onclick: () => done(false) }, words.no || "Cancel");
        const yes = h("button", { type: "button", class: "sr-btn sr-danger", onclick: () => done(true) }, words.yes || "Yes, do it");
        put(dialog, 
          h("h3", { id: `${id}-dlg-title` }, words.title || `Confirm: ${proposal.summary || proposal.action.replace(/_/g, " ")}`),
          h("p", {}, words.body || "The assistant wants to do this for you. It cannot be undone."),
          rows([["Action", proposal.action], ["Where", proposal.destination], ...Object.entries(proposal.arguments || {}).map(([k, v]) => [k.replace(/_/g, " "), typeof v === "string" ? v : JSON.stringify(v)])]),
          h("div", { class: "sr-row sr-end" }, no, yes));
        return { fallback: false, focus: no };
      });
    },
    /** Before another origin is contacted: name it, say why, and show what is sent. Escape means Decline. */
    consent(request) {
      return ask((done) => {
        const decline = h("button", { type: "button", class: "sr-btn sr-quiet", "data-d": "decline", onclick: () => done("decline") }, "Decline");
        const allow = h("button", { type: "button", class: "sr-btn", "data-d": "allow", onclick: () => done("allow") }, "Allow once");
        const always = h("button", { type: "button", class: "sr-btn sr-quiet", "data-d": "always", onclick: () => done("always") }, "Always allow on this page");
        const isMcp = request.kind === "mcp";
        put(dialog, 
          h("h3", { id: `${id}-dlg-title` }, isMcp ? "Use a tool server on another site?" : "Contact another site?"),
          h("p", {}, "This page wants to contact ", h("strong", {}, request.origin), ` to ${request.purpose || "read its public agent files"}.`),
          request.changed ? h("p", { class: "sr-warn" }, "This site's agent network has changed since you last approved it. Its instructions are different now.") : null,
          rows([["Address", request.url], ["Sent now", request.preview || "Nothing of yours: only a request for its public files."]]),
          h("p", { class: "sr-help" }, isMcp ? "The tool server receives only the arguments of each call. Your API key is never sent to it." : "Its agents then run here, in your browser, on your model. Your API key and private details are never sent to it."),
          h("div", { class: "sr-row sr-end" }, decline, always, allow));
        return { fallback: "decline", focus: decline };
      });
    },
    /** Before a write: show the destination and arguments in the conversation. */
    announce(proposal) {
      addStep(`Changing this page: ${proposal.summary || proposal.action.replace(/_/g, " ")} (${describeArgs(proposal.arguments)})`, "write");
    },
  };
  runtime.host = { ...host, ...(options.host || {}) };

  /* ---------- activity and trace [§5 "Observable execution"] ---------- */
  function addStep(text, kind = "") {
    if (!state.activity) return;
    state.activity.list.append(h("li", { class: kind ? `sr-step-${kind}` : "" }, text));
    state.activity.count += 1;
    state.activity.summary.textContent = `Working… ${state.activity.count} step${state.activity.count === 1 ? "" : "s"}`;
    scroll();
  }
  function traceLine(text, kind, detail) {
    const item = h("li", { class: `sr-t-${kind}` }, text);
    if (detail) item.append(h("details", {}, h("summary", {}, detail.label), h("pre", {}, detail.text)));
    traceList.append(item);
    while (traceList.children.length > 400) traceList.firstElementChild.remove();
  }
  runtime.on((event) => {
    if (event.type === "turn" && event.phase === "start") {
      const r = event.router;
      traceLine(`Message received. Router: ${r.kind === "live" ? `${r.origin} · ${r.model || "default model"}` : "demo model (scripted, in this page)"}`, "turn");
    } else if (event.type === "agent" && event.phase === "start") {
      addStep(`${event.agent} is working${event.home ? "" : ` (network ${event.network} from ${event.origin})`}`, "agent");
      traceLine(`Agent ${event.agent} started · network ${event.network} · depth ${event.depth} · tools: ${event.tools.join(", ") || "none"}`, "agent");
    } else if (event.type === "proposal") {
      const p = event.proposal;
      traceLine(`Proposed ${p.action} (${EFFECT_WORDS[p.effect] || p.effect}) at ${p.destination}`, "tool", { label: "Arguments shown to you", text: pretty(p.arguments) });
    } else if (event.type === "model" && event.phase === "request") {
      if (runtime.home && event.agent === runtime.home.front && event.network === runtime.home.name) state.liveText = "";
      traceLine(`Model request ${event.step + 1} for ${event.agent} → ${event.router.kind === "live" ? event.router.origin : "demo model"}`, "model", { label: `What the model was sent (${event.messages.length} messages, ${event.tools.length} tools)`, text: pretty({ model: event.model, tools: event.tools, messages: event.messages.map((m) => ({ ...m, content: typeof m.content === "string" ? short(m.content, 6000) : m.content })) }) });
    } else if (event.type === "tool" && event.phase === "call") {
      addStep(`${event.kind === "agent" ? "Asking agent" : event.kind === "remote" ? "Asking another site via" : "Using"} ${event.name}`, event.kind);
      traceLine(`${event.agent} called ${event.name} (${event.kind})`, "tool", { label: "Arguments", text: pretty(event.args) });
    } else if (event.type === "tool" && event.phase === "result") {
      traceLine(`${event.name} → ${event.status} in ${event.ms} ms`, event.status === "succeeded" ? "ok" : "warn", { label: "Result", text: event.summary });
    } else if (event.type === "question" && event.phase === "answered") {
      traceLine(`Asked you (${event.kind}${event.action ? `: ${event.action}` : event.origin ? `: ${event.origin}` : ""}) → ${event.answer}`, "question");
    } else if (event.type === "contact") {
      traceLine(`Contacted ${event.origin} to ${event.purpose} (consent: ${event.consent})`, "contact");
    } else if (event.type === "peer") {
      traceLine(`Loaded network ${event.network} from ${event.origin} · sha256 ${event.digest.slice(0, 12)}… ${event.pin.changed ? "· CHANGED since last approval" : event.pin.known ? "· same as last time" : "· first time, now pinned"}`, "contact");
    } else if (event.type === "private") {
      traceLine(`Private context ${event.direction} ${event.origin}: ${event.fields.length ? `fields ${event.fields.join(", ")} (values not shown)` : "nothing passed"}`, "private");
    } else if (event.type === "receipt") {
      traceLine(`Receipt ${event.receipt.request}: ${event.receipt.action} (${event.receipt.effect}) at ${event.receipt.origin}`, "ok");
    } else if (event.type === "note") {
      traceLine(`${event.level === "error" ? "Error" : "Note"}${event.code ? ` ${event.code}` : ""}: ${event.message}`, event.level === "error" ? "bad" : "warn");
      if (event.level !== "error") addStep(short(event.message, 200), "warn");
    } else if (event.type === "delta") {
      state.liveText += event.text;
      if (!state.frame) state.frame = requestAnimationFrame(() => { state.frame = 0; if (state.live) { state.live.replaceChildren(renderMarkdown(state.liveText)); scroll(); } });
    } else if (event.type === "router") showRouter();
  });

  /* ---------- sending ---------- */
  function setBusy(busy) {
    send.disabled = busy;
    stop.hidden = !busy;
    root.classList.toggle("sr-busy", busy);
    for (const button of suggest.querySelectorAll("button")) button.disabled = busy;
  }
  async function submit(text) {
    const message = String(text || "").trim();
    if (!message || runtime.busy) return null;
    bubble("user", message);
    input.value = "";
    autosize();
    const summary = h("summary", {}, "Working…");
    const list = h("ol");
    const steps = h("details", { class: "sr-steps", open: true }, summary, list);
    log.append(steps);
    state.activity = { summary, list, count: 0 };
    state.live = h("div", { class: "sr-msg sr-bot sr-live", "aria-busy": "true" });
    state.liveText = "";
    log.append(state.live);
    setBusy(true);
    scroll();
    let result;
    try {
      result = await runtime.run(message);
    } catch (error) {
      result = { ok: false, error: { code: error.code || "ERROR", message: error.message } };
    }
    if (state.frame) { cancelAnimationFrame(state.frame); state.frame = 0; }
    const count = state.activity.count;
    summary.textContent = `${count} step${count === 1 ? "" : "s"} — show what happened`;
    steps.open = false;
    if (!count) steps.remove();
    state.activity = null;
    state.live.removeAttribute("aria-busy");
    state.live.classList.remove("sr-live");
    if (result.ok) state.live.replaceChildren(renderMarkdown(result.text || "(The agent gave an empty answer.)"));
    else {
      state.live.remove();
      note(result.error.code === "STOPPED" ? "Stopped." : `Could not finish: ${result.error.message}`, result.error.code === "STOPPED" ? "info" : "error");
      if (result.error.code === "SETUP_REQUIRED") { setup.querySelector("details").open = true; keyInput.focus(); }
    }
    state.live = null;
    setBusy(false);
    scroll();
    if (typeof options.onTurn === "function") options.onTurn(result);
    return result;
  }
  function autosize() {
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight + 2, 160)}px`;
    input.style.overflowY = input.scrollHeight > 160 ? "auto" : "hidden";
  }
  input.addEventListener("input", autosize);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); submit(input.value); }
  });
  compose.addEventListener("submit", (event) => { event.preventDefault(); submit(input.value); });
  stop.addEventListener("click", () => runtime.stop());
  for (const text of options.suggestions || []) {
    suggest.append(h("button", { type: "button", class: "sr-suggestion", onclick: () => submit(text) }, text));
  }

  showRouter();
  showKeyLink();
  autosize();
  if (options.greeting) say(options.greeting);
  return { send: submit, say, note, element: root, host: runtime.host, input };
}

export default mountAssistant;
