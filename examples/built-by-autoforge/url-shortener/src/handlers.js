import nodeFs from "node:fs";
import nodePath from "node:path";
import { generateShortCode, isValidHttpUrl } from "./utils.js";
import { createLink, getLinkByCode, incrementClicks, getAllLinks } from "./db.js";

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon"
};

export function handleHealthz(req, res) {
  res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ ok: true }));
}

export async function handleApiCreateLink(req, res, db) {
  let bodyStr = "";
  let bodySize = 0;

  for await (const chunk of req) {
    bodySize += chunk.length;
    if (bodySize > 100 * 1024) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Request body exceeds 100 KB limit" }));
      return;
    }
    bodyStr += chunk;
  }

  let data;
  try {
    data = JSON.parse(bodyStr);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Invalid JSON payload" }));
    return;
  }

  if (!data || typeof data.url !== "string") {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Missing or invalid 'url' property" }));
    return;
  }

  const url = data.url.trim();
  if (!isValidHttpUrl(url)) {
    res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "URL must be a valid http:// or https:// address" }));
    return;
  }

  // Generate unique code with retries
  let code = "";
  let attempts = 0;
  while (attempts < 10) {
    const candidate = generateShortCode();
    if (!getLinkByCode(db, candidate)) {
      code = candidate;
      break;
    }
    attempts++;
  }

  if (!code) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Failed to generate unique short code" }));
    return;
  }

  try {
    const newLink = createLink(db, { code, url });
    res.writeHead(201, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(newLink));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: err.message || "Internal database error" }));
  }
}

export function handleApiListLinks(req, res, db) {
  try {
    const links = getAllLinks(db);
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(links));
  } catch (err) {
    res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: err.message || "Internal database error" }));
  }
}

export function handleRedirect(req, res, db, code) {
  const link = getLinkByCode(db, code);
  if (!link) {
    res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html>
<html>
<head><title>404 Not Found</title></head>
<body>
  <h1>404 Not Found</h1>
  <p>The short link <code>${escapeHtml(code)}</code> does not exist.</p>
  <p><a href="/">Back to Home</a></p>
</body>
</html>`);
    return;
  }

  incrementClicks(db, code);

  res.writeHead(302, {
    Location: link.url
  });
  res.end();
}

export function handleStaticFile(req, res, publicDir) {
  let pathname = new URL(req.url, "http://localhost").pathname;
  if (pathname === "/") {
    pathname = "/index.html";
  }

  const safePath = nodePath.normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const filePath = nodePath.join(publicDir, safePath);

  // Prevent path traversal outside publicDir
  const resolvedPublicDir = nodePath.resolve(publicDir);
  const resolvedFilePath = nodePath.resolve(filePath);

  if (!resolvedFilePath.startsWith(resolvedPublicDir)) {
    res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: "Forbidden" }));
    return;
  }

  nodeFs.stat(resolvedFilePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<!DOCTYPE html><html><body><h1>404 Not Found</h1></body></html>");
      return;
    }

    const ext = nodePath.extname(resolvedFilePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";

    res.writeHead(200, { "Content-Type": contentType });
    const stream = nodeFs.createReadStream(resolvedFilePath);
    stream.on("error", () => {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Internal server error reading file" }));
      }
    });
    stream.pipe(res);
  });
}

function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
