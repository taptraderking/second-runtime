# Second Runtime

**A web standard is real when a second runtime can run it.**

**Live site:** https://taptraderking.github.io/second-runtime/ · **Network address for other agentic sites:** `https://taptraderking.github.io/second-runtime/second_runtime_lab`

At least nine in ten open agentic websites today ship the same reference runtime (264 of the 291 sites on the challenge's list that answered on 24 Dec 2026). Second Runtime is another one: an independent browser runtime for the open agentic web, written against the public specification ([MVP Profile 0.3](https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/worldwide_agentic_web_mvp_spec.md)), in one readable file with no dependencies and no build step.

The site built around it is a lab. Give it the address of any agentic website and it reads that site's published files (after asking you), says whether the network is portable to a second runtime and why, and runs it. The lab is itself an open agentic website: three agents, described in JSON, operate the page through nine registered actions.

Entry for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/).

## Try it in one minute, with no key

```
node tools/serve.mjs site --port 8787
```

Open the address it prints (Node 22 or newer; nothing to install).

1. Press **Corner Tea, the bundled sample**. A card asks before the other site is contacted. Allow it once. The portability report appears: verdict, the agent graph, findings with their spec section.
2. Press **Run the probe**. The sample's two agents run on Second Runtime with a scripted model, and its page actions are reported as unavailable off its own page.
3. In **Ask the lab**, try "Explain the report", "What does the spec say about consent?", "How many listed sites run here?".
4. Type "Forget everything this page saved". The page, not the model, asks you to confirm.
5. Optional: paste an API key in the Model row. The same agents now run on a real model. The key stays in your browser and goes only to your provider.

Until you add a key, a *scripted demo model* answers. It is honest about it, and it only replaces the LLM: the published network, the agent loop, the actions, the dialogs and the limits are the real runtime.

## How each requirement of the challenge is met

| The site must contain | Where |
|---|---|
| A publicly accessible conforming `.json` file that describes an agent network and its capabilities | `site/second_runtime_lab.network.json` (3 agents, 9 site actions, 1 named link), listed by `site/agent-manifest.json`, with `site/links.json`. The sample site has its own: `site/examples/corner-tea/corner_tea.network.json`. |
| A `runtime` file that can run the agent network in the browser | `site/runtime/second-runtime.js` — the whole engine, one ES module. `site/runtime/second-runtime-ui.js` + `.css` are the optional page element. |
| An interface that lets users or agents interact with the network | The "Ask the lab" assistant on `site/index.html` (mounted by `site/js/app.js`). Other agentic sites call the network at `<site>/second_runtime_lab`. |
| An interface to configure LLMs and keys (optional) | The Model row and "AI model settings" in the assistant: key, provider, model name, router address, save, and "Forget my key". Eight presets, or any OpenAI-compatible router. |
| The network interacts with the website | Nine site actions registered in `site/js/app.js` (`siteActions`): 5 reads, 3 writes (shown before they run), 1 irreversible (`forget_everything`, asks first). The agents have no other way to touch the page. |
| …optionally with other agentic websites | The lab loads any agentic site by URL (`SecondRuntime.inspect`, `runPeer`), after a consent card that names the origin and the purpose. The named link `site_under_test` lets the front agent ask the loaded site's agents. Each loaded network is pinned by SHA-256 and a change asks again. |
| …and/or can be called by other agentic websites | The manifest and network file are static, CORS-readable files. The official check's R1 line says: "The reference runtime loads it and starts at the front agent." |

## Evidence

**Official conformance check: PASS.** The challenge's own script (`conformance/check_site.mjs`, the one judges run) was run against the locally served site on 24 Dec 2026:

```
node _upstream/agentic-web/conformance/check_site.mjs http://127.0.0.1:8787/ --local-site --chrome "<path to a Chromium browser>"
```

`Result: PASS. The files and the page meet the Stage 1 criteria.` Every file check passed, and so did P1 (runs the published network on a model), P3 (grounded capability), P4 (asks before the irreversible action; No ran nothing), P5 (partner) and P6 (the key goes only to the model router). P2, the one real-model request, was skipped because no provider key was set. The Corner Tea sample passes the same way. Full reports: `evidence/`.

What that run does not show: a real model accepting the page's requests (set `CONFORMANCE_OPENROUTER_API_KEY` and run again), and the https address (S2 is a WARN on localhost). Run the check again on the deployed URL before submitting.

**Tests: 51, all passing.** `node --test "tests/*.test.mjs"`. They cover the spec's own interoperability list (§6) and the rules the official check says it does not test: argument validation, unknown outcomes, bounded execution, exact-name peer resolution, private-context filtering, fail-closed behaviour, redirects, pinning, MCP consent, and that the key and private values never reach a prompt, a trace or another site. `site/data/spec.json` maps 36 spec sentences to the function and the test that hold them; the page shows that table.

**Census.** `node tools/census.mjs` reads every site on the challenge's public list the way a partner site's browser would, validates it and runs it once on Second Runtime with a scripted model. On 24 Dec 2026: 293 listed, 291 answered, **289 ran to the end as published**, 2 have to be refused by any runtime, 2 answered 404. At least 264 of the 291 ship the reference runtime's files, so these are networks built for another runtime. Data: `site/data/census.json`.

## What is in the folder

```
site/                          the static site (publish this folder)
  index.html, css/, js/        the lab page
  agent-manifest.json          the manifest
  second_runtime_lab.network.json   the agent network
  links.json
  runtime/second-runtime.js    the runtime
  runtime/second-runtime-ui.js the optional chat / settings / dialogs element
  data/census.json             census results
  data/spec.json               spec digest and trace table
  examples/corner-tea/         a complete agentic site in three small files
tools/serve.mjs                static server with the CORS header
tools/census.mjs               the census
tests/                         the test suite
evidence/                      official conformance reports
NOTES.md, PROGRESS.md          research notes and the build log
SUBMISSION.md, VIDEO_SCRIPT.md drafts for the Devpost entry
```

`_upstream/` (git-ignored) is a clone of the challenge repository, kept only to run its conformance check. Nothing from it is in `site/`.

## How the runtime works

`second-runtime.js`, with the spec section each part implements:

- **Load and validate** (§2, §3.1, §3.3). Reads `agent-manifest.json`, finds the network by exact name, fetches the file it names, fills `commondefs` tokens, and refuses a network with duplicate names, a missing reference, an invalid front agent, an unresolved `${…}` or a coded tool before any model call.
- **Agent loop** (§3.1). System prompt = the agent's published instructions. Tools = the agents, actions, peers and MCP tools it lists. Streaming, delegation, error results, bounded history.
- **Site actions** (§3.1, §5). Arguments are checked against the action's JSON Schema. A write is shown first. An irreversible action waits for the page's own dialog. A write that fails midway is reported as an unknown outcome and never repeated. Receipts are bound to the proposal.
- **Peers** (§3.2, §5). Origin policy, then a consent card, then the manifest and network are fetched without cookies or keys, validated and run here on the visitor's router. Redirects on third-party files are not followed. Cycles and depth are stopped.
- **Private context** (§2.1, §5). Shared inside a network, never put in a prompt or a trace, and passed to a peer only for fields an `allow` rule names.
- **Inference** (§4). A scripted default, or the visitor's key with eight presets or any OpenAI-compatible router. The key is attached to that one request and is redacted from errors. A missing key is a setup error, and the saved profile can be deleted.
- **Limits** (§3.1). Steps per agent, nesting depth, agent invocations, calls to other sites and elapsed time per message.
- **Extensions.** SHA-256 pinning of peer networks with re-consent on change (§7), a minimal MCP client (§3.1), and CRUSE presentations rendered as text (§7).

## Commands

```
node tools/serve.mjs site --port 8787     # serve the site with CORS
node --test "tests/*.test.mjs"            # 51 tests
node tools/census.mjs                     # rebuild site/data/census.json (reads ~290 public sites)
```

The official check (needs a clone of https://github.com/cognizant-ai-labs/agentic-web and Chrome, Chromium or Edge):

```
node <clone>/conformance/check_site.mjs https://<your-site>/                  # the deployed site
node <clone>/conformance/check_site.mjs http://127.0.0.1:8787/ --local-site   # the local one
```

## Deploy to GitHub Pages

1. Make this folder the root of a new public repository and push it.
2. Repository → Settings → Pages → Source: **GitHub Actions**. The included workflow (`.github/workflows/pages.yml`) runs the tests and publishes `site/`.
3. The site is at `https://<user>.github.io/<repo>/`. Its network URL is `https://<user>.github.io/<repo>/second_runtime_lab`. GitHub Pages already sends `Access-Control-Allow-Origin: *`, which other agentic sites need.
4. Run the official check against the https address, once without a key and once with `CONFORMANCE_OPENROUTER_API_KEY` set to a low-limit key.

Nothing in the site depends on its address, so it works under any path.

## Use the runtime in your own site

Copy `site/runtime/` next to your page, write `agent-manifest.json` and your network as JSON, and register your page's functions:

```js
import { SecondRuntime } from "./runtime/second-runtime.js";
import { mountAssistant } from "./runtime/second-runtime-ui.js";

const runtime = await SecondRuntime.create({
  actions: [{
    name: "place_order", effect: "irreversible",
    description: "Places the order in the basket.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => shop.placeOrder(),
  }],
});
mountAssistant(document.querySelector("#assistant"), runtime);
```

`site/examples/corner-tea/` is the worked example, and it passes the official check.

## Limits

- It runs no publisher code: a network with coded tools is refused. Toolbox tools of other runtimes are reported as unavailable.
- CRUSE presentations are shown as text, not drawn as widgets.
- There is no cross-site action bridge and no WebMCP. A site that calls this network gets its agents and their instructions, not this page's actions.
- It reads the JSON serialization of a network, not HOCON source.
- The browser can call a provider only if the provider allows it (CORS). Scripts of the page can read a saved key; the page loads no third-party script and sets a Content Security Policy.
- The demo model is scripted. The probe shows that a graph executes, not how good a real model's answers are.
- The census is a snapshot of one day and is not the challenge's conformance check.
- The official check was run on Windows with Microsoft Edge. Its documentation says Windows is untested.

## Credits and licence

Apache-2.0 (see `LICENSE`, `NOTICE`). The specification, the conformance check and the reference runtime are by Cognizant AI Lab and contributors. The reference runtime's source was read for interoperability details (router presets, file shapes); none of its code is included.

By Sabyasachi Panda. Built with Claude Code (Anthropic), an AI coding agent.
