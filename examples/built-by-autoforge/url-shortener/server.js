import nodeProcess from "node:process";
import nodePath from "node:path";
import { createApp } from "./src/app.js";

const PORT = parseInt(nodeProcess.env.PORT || "3000", 10);
const HOST = nodeProcess.env.HOST || "127.0.0.1";
const DATA_DIR = nodeProcess.env.DATA_DIR || "./data";

const resolvedDataDir = nodePath.resolve(process.cwd(), DATA_DIR);

const server = createApp({ dataDir: resolvedDataDir });

server.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}/`);
});

const shutdown = () => {
  console.log("Shutting down gracefully...");
  server.close(() => {
    console.log("Server closed.");
    nodeProcess.exit(0);
  });

  setTimeout(() => {
    console.error("Forced shutdown due to timeout.");
    nodeProcess.exit(1);
  }, 5000).unref();
};

nodeProcess.on("SIGINT", shutdown);
nodeProcess.on("SIGTERM", shutdown);
