import fs from "node:fs";
import path from "node:path";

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

export function serveStaticFile(req, res, publicDir) {
  try {
    let urlPath = new URL(req.url, `http://${req.headers.host || "localhost"}`).pathname;
    if (urlPath === "/") {
      urlPath = "/index.html";
    }

    const resolvedPublicDir = path.resolve(publicDir);
    const safePath = path.normalize(path.join(resolvedPublicDir, urlPath));

    if (!safePath.startsWith(resolvedPublicDir)) {
      res.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Forbidden" }));
      return;
    }

    fs.stat(safePath, (err, stats) => {
      if (err || !stats.isFile()) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Not Found" }));
        return;
      }

      const ext = path.extname(safePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";

      res.writeHead(200, { "Content-Type": contentType });
      const stream = fs.createReadStream(safePath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: "Internal Server Error" }));
        }
      });
      stream.pipe(res);
    });
  } catch {
    if (!res.headersSent) {
      res.writeHead(400, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Bad Request" }));
    }
  }
}
