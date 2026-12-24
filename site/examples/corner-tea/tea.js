// Corner Tea — a complete agentic website on Second Runtime.
//
// The page owns its data and its three operations. The page's own buttons and
// the agents call the same functions; the agents reach them only as site
// actions, each marked read, write or irreversible.

import { SecondRuntime } from "../../runtime/second-runtime.js";
import { mountAssistant } from "../../runtime/second-runtime-ui.js";
import { createDemoModel } from "../../js/demo-model.js";

/* ---------- the shop: data and operations ---------- */

const MENU = [
  { id: "masala_chai", name: "Masala chai", price: 20, caffeine: "medium", brew: "Simmer the leaves with crushed ginger and cardamom in water for 3 minutes, add milk, and bring it to the boil twice. Strain." },
  { id: "darjeeling", name: "Darjeeling first flush", price: 45, caffeine: "medium", brew: "Water at 85 °C, 3 minutes, no milk. Light and floral; it turns bitter if it is left longer." },
  { id: "assam", name: "Assam breakfast", price: 30, caffeine: "high", brew: "Boiling water, 4 minutes. Strong and malty; it takes milk well." },
  { id: "kahwa", name: "Kashmiri kahwa", price: 40, caffeine: "low", brew: "Green tea with saffron, cinnamon and cardamom at 80 °C for 3 minutes, served with slivered almonds." },
  { id: "tulsi", name: "Tulsi ginger", price: 25, caffeine: "none", brew: "Boiling water, 5 minutes, covered. A herbal infusion with no tea leaf, so it has no caffeine." },
];
const basket = new Map();
let lastOrder = null;

const shop = {
  menu: () => MENU.map((tea) => ({ ...tea, price: `₹${tea.price}` })),
  add(id, quantity = 1) {
    const tea = MENU.find((item) => item.id === id);
    if (!tea) return { ok: false, reason: `There is no tea '${id}'. The ids are: ${MENU.map((item) => item.id).join(", ")}.` };
    basket.set(id, Math.min((basket.get(id) || 0) + quantity, 20));
    render();
    return { added: tea.name, quantity, basket: shop.basket() };
  },
  basket() {
    const lines = [...basket.entries()].map(([id, quantity]) => { const tea = MENU.find((item) => item.id === id); return { id, name: tea.name, quantity, line_total: tea.price * quantity }; });
    return { lines, total: `₹${lines.reduce((sum, line) => sum + line.line_total, 0)}` };
  },
  placeOrder() {
    const order = shop.basket();
    if (!order.lines.length) return { ok: false, reason: "The basket is empty. Add a tea first." };
    lastOrder = { number: `CT-${String(Date.now()).slice(-5)}`, ...order, note: "Demo order: no payment was taken and no tea will be sent." };
    basket.clear();
    render();
    return lastOrder;
  },
};

/* ---------- the page ---------- */

const el = (tag, text, attrs = {}) => { const node = document.createElement(tag); if (text) node.textContent = text; for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v); return node; };

function render() {
  const menu = document.querySelector("#menu");
  menu.replaceChildren(...MENU.map((tea) => {
    const item = el("li");
    const button = el("button", "Add", { type: "button", "aria-label": `Add ${tea.name} to the basket` });
    button.addEventListener("click", () => shop.add(tea.id));
    item.append(el("strong", `${tea.name} · ₹${tea.price}`), button, el("p", `Caffeine: ${tea.caffeine}. ${tea.brew}`));
    return item;
  }));
  const box = document.querySelector("#basket");
  const current = shop.basket();
  box.replaceChildren();
  if (lastOrder && !current.lines.length) box.append(el("p", `Demo order ${lastOrder.number} placed: ${lastOrder.total}. No payment was taken.`, { class: "done" }));
  if (!current.lines.length) { box.append(el("p", "Nothing in the basket yet.")); return; }
  const list = el("ul");
  for (const line of current.lines) list.append(el("li", `${line.quantity} × ${line.name} — ₹${line.line_total}`));
  const order = el("button", "Place demo order", { type: "button" });
  order.addEventListener("click", () => shop.placeOrder());
  box.append(list, el("p", `Total ${current.total}`, { class: "total" }), order);
}
render();

/* ---------- the agents' way in: three site actions ---------- */

const actions = [
  { name: "get_menu", effect: "read", description: "Reads today's teas with price, caffeine and brewing notes, and the visitor's basket.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    handler: () => ({ teas: shop.menu(), basket: shop.basket() }) },
  { name: "add_to_basket", effect: "write", description: "Adds a tea to the visitor's basket.",
    parameters: { type: "object", properties: { id: { type: "string", enum: MENU.map((tea) => tea.id), description: "The tea's id." }, quantity: { type: "integer", minimum: 1, maximum: 10, description: "How many cups." } }, required: ["id"], additionalProperties: false },
    summarize: (args) => `add ${args.quantity || 1} × ${args.id.replace(/_/g, " ")} to the basket`,
    handler: (args) => shop.add(args.id, args.quantity || 1) },
  { name: "place_order", effect: "irreversible", description: "Places a demo order for what is in the basket. No payment is taken.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    summarize: () => `place a demo order for ${shop.basket().total}`,
    handler: () => shop.placeOrder() },
];

/* ---------- a scripted model for visitors with no key (two small rules) ---------- */

const teaIn = (text) => MENU.find((tea) => text.includes(tea.name.toLowerCase().split(" ")[0]) || text.includes(tea.id.replace(/_/g, " ")));
const count = (text) => { const words = { two: 2, three: 3, four: 4, five: 5 }; const digit = /\b(\d{1,2})\b/.exec(text); if (digit) return Math.max(1, Math.min(10, Number(digit[1]))); for (const [word, n] of Object.entries(words)) if (text.includes(word)) return n; return 1; };
const policies = {
  tea_host(c) {
    const tea = teaIn(c.text);
    if (/\b(order|checkout|buy|pay)\b/.test(c.text)) {
      const placed = c.got("website_place_order");
      if (!placed) return { calls: [{ name: "website_place_order", args: {} }] };
      if (placed.declined) return { text: "No order was placed. Your basket is as you left it." };
      if (placed.value) return { text: `Demo order **${placed.value.number}** is placed: ${placed.value.total}. ${placed.value.note}` };
      return { text: `I could not place it: ${placed.refused || placed.content}` };
    }
    if (/\b(add|basket|want|get me|i'll have|i will have)\b/.test(c.text) && tea) {
      const added = c.got("website_add_to_basket");
      if (!added) return { calls: [{ name: "website_add_to_basket", args: { id: tea.id, quantity: count(c.text) } }] };
      return { text: added.value ? `Added. Your basket is now ${added.value.basket.total}. Say **place my order** when you are ready.` : `I could not add it: ${added.refused || added.content}` };
    }
    if (/\b(brew|steep|temperature|how long|make)\b/.test(c.text)) {
      const advice = c.got("brew_advisor");
      return advice ? { text: advice.content } : { calls: [{ name: "brew_advisor", args: { request: c.userText } }] };
    }
    const menu = c.got("website_get_menu");
    if (!menu) return { calls: [{ name: "website_get_menu", args: {} }] };
    if (!menu.value) return { text: "I could not read the menu." };
    return { text: ["Today we have:", "", ...menu.value.teas.map((t) => `- **${t.name}** — ${t.price}, caffeine ${t.caffeine}`), "", "Ask me how to brew one, or to add it to your basket.", "", "*A scripted demo model is answering. Paste an API key above for a real one.*"].join("\n") };
  },
  brew_advisor(c) {
    const menu = c.got("website_get_menu");
    if (!menu) return { calls: [{ name: "website_get_menu", args: {} }] };
    const tea = teaIn(c.text);
    const found = tea && menu.value ? menu.value.teas.find((t) => t.id === tea.id) : null;
    return { text: found ? `**${found.name}**: ${found.brew}` : "Tell me which tea: masala chai, Darjeeling, Assam, kahwa or tulsi." };
  },
};

/* ---------- start ---------- */

const mount = document.querySelector("#assistant");
try {
  const runtime = await SecondRuntime.create({ actions, demoRouter: createDemoModel({ policies }) });
  mountAssistant(mount, runtime, {
    title: "Ask Corner Tea",
    placeholder: "Ask about a tea, or ask for one…",
    greeting: "Namaste. Ask what we have, how to brew it, or ask me to add something to your basket.",
    suggestions: ["What teas do you have?", "How do I brew the Darjeeling?", "Add two masala chai to my basket", "Place my order"],
    labels: { confirm: { place_order: { title: "Place this demo order?", body: "The assistant wants to place the order in your basket. This is a demo: no payment is taken and no tea is sent.", yes: "Place the order", no: "Not now" } } },
  });
} catch (error) {
  mount.textContent = `The assistant could not start (${error.message}). The menu and basket above still work. Serve this folder over http, for example with: node tools/serve.mjs site`;
}
