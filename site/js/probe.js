// The portability probe: run a published network once on Second Runtime with a
// scripted model, and report what happened. Shared by the lab page and
// tools/census.mjs. No AI key. Only the network's own published files are read:
// every question about another origin, and every tool server (MCP), is answered
// "decline", so the probe never calls a tool that could change something.

import { createProbeModel } from "./demo-model.js";

export const PROBE_REQUEST = "Portability probe: use each of your tools once, then answer in one sentence.";

/**
 * :param runtime: A SecondRuntime. Its router and host are restored afterwards.
 * :param url: The network URL to run.
 * :return: { network, completed, answer, error, agents_started, tools_called, tools_unavailable, contacts_declined, model_requests }
 */
export async function runProbe(runtime, url) {
  const events = [];
  const off = runtime.on((event) => events.push(event));
  const host = runtime.host;
  const origin = new URL(url).origin;
  runtime.host = { ...host, consent: (request) => (request.kind !== "mcp" && request.origin === origin ? "allow" : "decline"), confirm: () => false, announce: undefined };
  runtime.setRouter(createProbeModel());
  let result;
  try {
    result = await runtime.runPeer(url, PROBE_REQUEST, { purpose: "run its published agent network once with a scripted model" });
  } finally {
    off();
    runtime.host = host;
    runtime.setRouter(null);
  }
  const unique = (list) => list.filter((v, i) => list.indexOf(v) === i);
  const unavailable = [];
  for (const event of events) {
    if (event.type === "note" && event.code === "UNAVAILABLE_CAPABILITY") for (const item of event.items || []) unavailable.push(item.name);
  }
  const peer = events.find((event) => event.type === "peer");
  return {
    network: (result && result.network) || (peer && peer.network) || "",
    completed: Boolean(result && result.ok),
    answer: result && result.ok ? result.text : "",
    error: result && !result.ok ? result.error.message : null,
    agents_started: unique(events.filter((e) => e.type === "agent" && e.phase === "start").map((e) => e.agent)),
    tools_called: events.filter((e) => e.type === "tool" && e.phase === "call").length,
    tools_unavailable: unique(unavailable),
    contacts_declined: events.filter((e) => e.type === "note" && (e.code === "CONSENT_DECLINED" || e.code === "ORIGIN_DENIED")).length,
    model_requests: events.filter((e) => e.type === "model" && e.phase === "request").length,
    digest: peer ? peer.digest : "",
  };
}
