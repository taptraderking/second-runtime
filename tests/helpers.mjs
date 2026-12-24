// Test helpers: in-memory agent sites, a scripted model, an OpenAI-compatible
// stand-in router and a minimal MCP server. Everything listens on 127.0.0.1
// and nothing leaves this computer.

import { createServer } from "node:http";

const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
const readBody = (request) => new Promise((resolve) => {
  let data = "";
  request.on("data", (chunk) => { data += chunk; });
  request.on("end", () => resolve(data));
});

/**
 * Serve a set of files from memory.
 *
 * :param files: { "/path": string | object } — objects are sent as JSON.
 * :param options: { cors: send Access-Control-Allow-Origin (default true), redirect: { "/from": "http://..." } }
 * :return: { origin, requests, files, close }
 */
export async function startSite(files, options = {}) {
  const requests = [];
  const cors = options.cors !== false;
  const server = createServer((request, response) => {
    const path = new URL(request.url, "http://x").pathname;
    requests.push({ method: request.method, path, headers: { ...request.headers } });
    const headers = cors ? { "Access-Control-Allow-Origin": "*" } : {};
    if (options.redirect && options.redirect[path]) {
      response.writeHead(302, { ...headers, Location: options.redirect[path] });
      response.end();
      return;
    }
    if (!(path in files)) {
      response.writeHead(404, { ...headers, "Content-Type": "text/plain" });
      response.end("Not found");
      return;
    }
    const value = files[path];
    const body = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    response.writeHead(200, { ...headers, "Content-Type": path.endsWith(".json") ? "application/json" : "text/plain" });
    response.end(body);
  });
  const port = await listen(server);
  return { origin: `http://127.0.0.1:${port}`, requests, files, close: () => new Promise((r) => server.close(r)) };
}

/**
 * A model that answers from a function instead of an LLM. It has the same
 * interface as the runtime's routers, and it keeps every request it was sent.
 *
 * :param script: (request, count) => { text } | { calls: [{ name, args }] }
 */
export function scriptedRouter(script) {
  const requests = [];
  return {
    kind: "scripted",
    model: "scripted",
    requests,
    describe: () => ({ kind: "scripted", name: "Scripted test model", origin: "", model: "scripted", keyed: false }),
    async complete(request) {
      requests.push(JSON.parse(JSON.stringify({ messages: request.messages, tools: request.tools, meta: request.meta, model: request.model })));
      const reply = (await script(request, requests.length)) || {};
      return {
        text: reply.text || "",
        toolCalls: (reply.calls || []).map((call, i) => ({ id: `call_${requests.length}_${i}`, name: call.name, argumentsText: typeof call.args === "string" ? call.args : JSON.stringify(call.args || {}) })),
        usage: null,
      };
    },
  };
}

/** Every string the model was sent in one scripted router, joined, to search for things that must not be there. */
export const everythingSent = (router) => JSON.stringify(router.requests);

/** The names of the tools in a model request. */
export const toolNames = (request) => (request.tools || []).map((t) => t.function.name);

/** The last tool result in a model request's messages. */
export function lastToolResult(request) {
  const tools = request.messages.filter((m) => m.role === "tool");
  return tools.length ? tools[tools.length - 1].content : null;
}

/**
 * An OpenAI-compatible chat-completions server. It records each request and
 * answers from a function, streamed when the request asks for a stream.
 *
 * :param script: (body, count) => { text } | { calls: [{ name, args }] } | { status, body }
 */
export async function startModelServer(script) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, OPTIONS" };
    if (request.method === "OPTIONS") { response.writeHead(204, cors); response.end(); return; }
    const text = await readBody(request);
    let body = {};
    try { body = JSON.parse(text); } catch { /* keep empty */ }
    requests.push({ path: new URL(request.url, "http://x").pathname, headers: { ...request.headers }, body });
    const reply = (await script(body, requests.length)) || {};
    if (reply.status) {
      response.writeHead(reply.status, { ...cors, "Content-Type": "application/json" });
      response.end(JSON.stringify(reply.body || { error: { message: "refused" } }));
      return;
    }
    const calls = (reply.calls || []).map((call, i) => ({ id: `call_${requests.length}_${i}`, type: "function", function: { name: call.name, arguments: JSON.stringify(call.args || {}) } }));
    if (body.stream) {
      response.writeHead(200, { ...cors, "Content-Type": "text/event-stream" });
      const send = (delta, finish = null) => response.write(`data: ${JSON.stringify({ id: "x", model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      send({ role: "assistant" });
      for (const piece of (reply.text || "").match(/.{1,7}/gs) || []) send({ content: piece });
      calls.forEach((call, index) => {
        send({ tool_calls: [{ index, id: call.id, type: "function", function: { name: call.function.name, arguments: "" } }] });
        for (const piece of call.function.arguments.match(/.{1,5}/gs) || []) send({ tool_calls: [{ index, function: { arguments: piece } }] });
      });
      send({}, calls.length ? "tool_calls" : "stop");
      response.end("data: [DONE]\n\n");
      return;
    }
    response.writeHead(200, { ...cors, "Content-Type": "application/json" });
    response.end(JSON.stringify({ id: "x", model: body.model, choices: [{ index: 0, message: { role: "assistant", content: reply.text || null, tool_calls: calls.length ? calls : undefined }, finish_reason: calls.length ? "tool_calls" : "stop" }] }));
  });
  const port = await listen(server);
  return { origin: `http://127.0.0.1:${port}`, baseUrl: `http://127.0.0.1:${port}/v1`, requests, close: () => new Promise((r) => server.close(r)) };
}

/**
 * A minimal MCP server (Streamable HTTP, JSON answers) with one tool, "lookup".
 * It can also serve a site's files from the same origin: files is { "/path": object }.
 */
export async function startMcpServer(files = {}) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Expose-Headers": "Mcp-Session-Id" };
    if (request.method === "OPTIONS") { response.writeHead(204, cors); response.end(); return; }
    if (request.method === "GET") {
      const path = new URL(request.url, "http://x").pathname;
      const value = typeof files === "function" ? files(path) : files[path];
      response.writeHead(value === undefined ? 404 : 200, { ...cors, "Content-Type": "application/json" });
      response.end(value === undefined ? "{}" : JSON.stringify(value));
      return;
    }
    const message = JSON.parse((await readBody(request)) || "{}");
    requests.push({ method: message.method, params: message.params, headers: { ...request.headers } });
    if (message.id === undefined) { response.writeHead(202, cors); response.end(); return; }
    let result = {};
    if (message.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stub", version: "1" } };
    else if (message.method === "tools/list") result = { tools: [
      { name: "lookup", description: "Looks up a word.", inputSchema: { type: "object", properties: { word: { type: "string" } }, required: ["word"] } },
      { name: "hidden", description: "Not offered.", inputSchema: { type: "object", properties: {} } },
    ] };
    else if (message.method === "tools/call") result = { content: [{ type: "text", text: `definition of ${message.params.arguments.word}` }] };
    response.writeHead(200, { ...cors, "Content-Type": "application/json", "Mcp-Session-Id": "session-1" });
    response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  const port = await listen(server);
  return { url: `http://127.0.0.1:${port}/mcp`, origin: `http://127.0.0.1:${port}`, requests, close: () => new Promise((r) => server.close(r)) };
}

/** A localStorage stand-in. */
export function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => { map.set(k, String(v)); }, removeItem: (k) => { map.delete(k); }, map };
}

/** The request parameter every agent in these tests takes. */
export const REQUEST = { type: "object", properties: { request: { type: "string" } }, required: ["request"] };

/** Build a manifest for one network. */
export function manifestFor(name, front, extra = {}) {
  return {
    brand: name,
    networks: [{ name, front_man: front, hocon: `./${name}.network.json`, description: `${name} test network` }],
    llm_router: { base_url: "browser://demo", mock: true, byok_router: "https://openrouter.ai/api/v1" },
    allowed_peers: [],
    peer_policy: { mode: "closed", deny_origins: [] },
    ...extra,
  };
}
