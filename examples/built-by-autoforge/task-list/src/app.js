import { createServer } from "node:http";
import path from "node:path";
import { initDatabase } from "./db.js";
import { serveStaticFile } from "./static.js";
import {
  handleGetTasks,
  handleCreateTask,
  handleUpdateTask,
  handleDeleteTask,
} from "./routes/tasks.js";

export function createApp({ dataDir = "./data" } = {}) {
  const db = initDatabase(dataDir);
  const publicDir = path.resolve(process.cwd(), "public");

  return createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);
      const pathname = urlObj.pathname;
      const method = req.method.toUpperCase();

      if (pathname === "/healthz" && method === "GET") {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      if (pathname === "/api/tasks" && method === "GET") {
        handleGetTasks(db, res);
        return;
      }

      if (pathname === "/api/tasks" && method === "POST") {
        await handleCreateTask(db, req, res);
        return;
      }

      const matchTaskRoute = pathname.match(/^\/api\/tasks\/([^/]+)$/);
      if (matchTaskRoute) {
        const id = matchTaskRoute[1];
        if (method === "PATCH") {
          await handleUpdateTask(db, req, res, id);
          return;
        }
        if (method === "DELETE") {
          handleDeleteTask(db, res, id);
          return;
        }
        res.writeHead(405, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "Method Not Allowed" }));
        return;
      }

      if (pathname.startsWith("/api/")) {
        res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({ error: "API Endpoint Not Found" }));
        return;
      }

      if (method === "GET" || method === "HEAD") {
        serveStaticFile(req, res, publicDir);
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
}
