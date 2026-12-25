import nodeHttp from "node:http";
import nodePath from "node:path";
import { initDb } from "./db.js";
import {
  handleHealthz,
  handleApiCreateLink,
  handleApiListLinks,
  handleRedirect,
  handleStaticFile
} from "./handlers.js";

export function createApp({ dataDir }) {
  const db = initDb(dataDir);
  const publicDir = nodePath.resolve(process.cwd(), "public");

  const server = nodeHttp.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = urlObj.pathname;
      const method = req.method || "GET";

      if (pathname === "/healthz" && method === "GET") {
        handleHealthz(req, res);
        return;
      }

      if (pathname === "/api/links") {
        if (method === "GET") {
          handleApiListLinks(req, res, db);
          return;
        }
        if (method === "POST") {
          await handleApiCreateLink(req, res, db);
          return;
        }
        res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
      }

      // Check if pathname matches /:code (e.g. /ABC1234 or /ab12XY)
      // 6-character alphanumeric short code
      const match = pathname.match(/^\/([a-zA-Z0-9]{6})$/);
      if (match && method === "GET") {
        const code = match[1];
        handleRedirect(req, res, db, code);
        return;
      }

      if (method === "GET") {
        handleStaticFile(req, res, publicDir);
        return;
      }

      res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ error: "Method Not Allowed" }));
    } catch (err) {
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: err.message || "Internal Server Error" }));
      }
    }
  });

  return server;
}
