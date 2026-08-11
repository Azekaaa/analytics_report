// DEVIATION (T1, see /DEVIATIONS.md): stands in for `vite`/`vite dev`,
// which is not installable in this sandbox (no npm registry access).
// This is a minimal static file server using only Node's standard
// library (`http`, `fs`, `path`) — no dependencies, no bundling, no
// hot reload. It serves this directory as-is.
//
// SAME-ORIGIN API PROXY (code review follow-up, Priority 2): `client.js`
// calls the backend with relative URLs (`/upload`, `/dashboard`, etc.)
// on purpose — see the architecture decision below. This dev server
// only served static files, and the backend runs on a different port,
// so following the README's own documented startup steps and opening
// this server's URL in a browser previously 404'd on every API call:
// the frontend's relative fetches resolved against *this* server's
// origin, which had no `/upload` route at all. Confirmed and fixed —
// requests to the backend's known API paths are now proxied straight
// through to the real backend, so the browser only ever talks to one
// origin. No CORS handling was added anywhere (see the decision note
// below) — this proxy is the fix, not a workaround alongside a
// different one.
//
// ARCHITECTURE DECISION: same-origin via this proxy, not CORS. The
// backend never sets `Access-Control-Allow-Origin` and shouldn't:
// SPEC.md's own model is a single small trusted team using this from
// one place, and every request already flows through this dev
// server (or, in a real deployment, an equivalent reverse proxy) —
// there's no scenario in this project's architecture where the
// browser needs to make a genuinely cross-origin request. Permissive
// CORS would be an unnecessary attack-surface increase for a
// capability nothing here actually needs.

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const BACKEND_HOST = process.env.BACKEND_HOST || "127.0.0.1";
const BACKEND_PORT = Number(process.env.BACKEND_PORT || 8000);

// The backend's known API paths (backend/api/routes.py's ROUTES table).
// Everything else is served as a static file.
const API_PATHS = new Set(["/health", "/upload", "/dashboard", "/at-risk/export"]);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};

function resolveFilePath(urlPath) {
  const withoutQuery = urlPath.split("?")[0];
  const safeRelative = path
    .normalize(decodeURIComponent(withoutQuery))
    .replace(/^(\.\.[/\\])+/, "");
  const relative = safeRelative === "/" ? "index.html" : safeRelative.replace(/^[/\\]/, "");
  return path.join(ROOT, relative);
}

function isApiRequest(urlPath) {
  const pathname = urlPath.split("?")[0];
  return API_PATHS.has(pathname);
}

// Streams the incoming request straight through to the backend and
// streams the backend's response straight back — no manual buffering
// or re-serialization of the body. This matters concretely: T22's e2e
// suite found that capturing-and-replaying a multipart file upload's
// body (via Playwright's `postDataBuffer()`) silently dropped the
// actual file bytes in some cases. Direct piping avoids that entire
// class of bug, on both the request and response side.
function proxyToBackend(req, res) {
  const proxyReq = http.request(
    {
      hostname: BACKEND_HOST,
      port: BACKEND_PORT,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `${BACKEND_HOST}:${BACKEND_PORT}` },
      timeout: 15000,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode, proxyRes.headers);
      proxyRes.pipe(res);
    }
  );

  proxyReq.on("timeout", () => {
    proxyReq.destroy(new Error("Backend request timed out"));
  });

  proxyReq.on("error", (error) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json; charset=utf-8" });
    }
    res.end(JSON.stringify({ detail: `Backend unreachable: ${error.message}` }));
  });

  req.pipe(proxyReq);
}

const server = http.createServer((req, res) => {
  if (isApiRequest(req.url)) {
    proxyToBackend(req, res);
    return;
  }

  const filePath = resolveFilePath(req.url);
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    const ext = path.extname(filePath);
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(data);
  });
});

function startServer() {
  server.listen(PORT, "127.0.0.1", () => {
    console.log(
      `Frontend serving on http://127.0.0.1:${PORT} (stdlib http server stand-in for Vite — see DEVIATIONS.md)\n` +
        `API requests (${[...API_PATHS].join(", ")}) proxied to http://${BACKEND_HOST}:${BACKEND_PORT}`
    );
  });
}

// Bug fixed during code review follow-up: this used to call
// `server.listen(...)` unconditionally at module scope, which meant
// merely *importing* this file (e.g. a test grabbing `isApiRequest`)
// started a real network listener as a side effect — and kept that
// test process alive indefinitely, since an active TCP listener
// prevents Node's event loop from ever going idle. Only start
// listening when this file is run directly (`node dev_server.js`),
// the standard Node ESM "am I the entry point" check — importing it
// as a module (tests, or any other script) no longer has that
// side effect.
if (import.meta.url === `file://${process.argv[1]}`) {
  startServer();
}

export { server, resolveFilePath, isApiRequest, startServer };
