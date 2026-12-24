#!/usr/bin/env node
// A tiny static server for an open agentic website.
//
//   node tools/serve.mjs [folder] [--port 8787] [--host 127.0.0.1] [--quiet]
//
// It serves files the way a static host such as GitHub Pages does, and sends
// "Access-Control-Allow-Origin: *" so that other agentic websites can read the
// public agent files (spec §3.3, §3.4). No dependencies. Node 20+.

import { createServer } from "node:http";
import { createReadStream, existsSync, statSync } from "node:fs";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".hocon": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/**
 * Create the server without starting it.
 *
 * :param root: The folder to serve.
 * :param log: Called with one line per request, or null.
 * :return: A node:http server.
 */
export function createStaticServer(root, log = null) {
  const base = resolve(root);
  return createServer((request, response) => {
    const send = (status, headers, body) => {
      response.writeHead(status, { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
      response.end(body);
      if (log) log(`${request.method} ${request.url} -> ${status}`);
    };
    if (request.method === "OPTIONS") {
      send(204, { "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS", "Access-Control-Allow-Headers": "*" });
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      send(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET, HEAD, OPTIONS" }, "This server only serves files.\n");
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      send(400, { "Content-Type": "text/plain; charset=utf-8" }, "Bad request.\n");
      return;
    }
    const target = normalize(join(base, pathname));
    if (target !== base && !target.startsWith(base + sep)) {
      send(403, { "Content-Type": "text/plain; charset=utf-8" }, "Outside the served folder.\n");
      return;
    }
    let file = target;
    if (existsSync(file) && statSync(file).isDirectory()) {
      if (!pathname.endsWith("/")) {
        // Like GitHub Pages: a folder without its slash redirects to the folder.
        send(301, { Location: `${pathname}/${new URL(request.url, "http://localhost").search}` });
        return;
      }
      file = join(file, "index.html");
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      const missing = join(base, "404.html");
      if (existsSync(missing)) {
        response.writeHead(404, { "Access-Control-Allow-Origin": "*", "Content-Type": TYPES[".html"], "Cache-Control": "no-store" });
        createReadStream(missing).pipe(response);
      } else send(404, { "Content-Type": "text/plain; charset=utf-8" }, "Not found.\n");
      if (log) log(`${request.method} ${request.url} -> 404`);
      return;
    }
    const type = TYPES[extname(file).toLowerCase()] || "application/octet-stream";
    response.writeHead(200, {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Type": type,
      "Content-Length": statSync(file).size,
    });
    if (request.method === "HEAD") response.end();
    else createReadStream(file).pipe(response);
    if (log) log(`${request.method} ${request.url} -> 200`);
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const flag = (name, fallback) => {
    const at = args.indexOf(name);
    if (at < 0) return fallback;
    const value = args[at + 1];
    args.splice(at, 2);
    return value;
  };
  const quiet = args.includes("--quiet");
  if (quiet) args.splice(args.indexOf("--quiet"), 1);
  const port = Number(flag("--port", "8787"));
  const host = flag("--host", "127.0.0.1");
  const folder = resolve(args[0] || "site");
  if (!existsSync(folder)) {
    console.error(`No such folder: ${folder}`);
    process.exit(2);
  }
  const server = createStaticServer(folder, quiet ? null : (line) => console.log(line));
  server.on("error", (error) => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is in use. Try --port ${port + 1}.` : String(error));
    process.exit(1);
  });
  server.listen(port, host, () => {
    const shown = host.includes(":") ? `[${host}]` : host;
    console.log(`Serving ${folder}\n  http://${shown}:${port}/\nCORS: Access-Control-Allow-Origin: * on every file. Ctrl+C to stop.`);
  });
}
