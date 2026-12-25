import { createApp } from "./src/app.js";

const port = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const host = process.env.HOST || "127.0.0.1";
const dataDir = process.env.DATA_DIR || "./data";

const server = createApp({ dataDir }).listen(port, host, () => {
  console.log(`Server running at http://${host}:${port}/`);
});

const shutdown = () => {
  server.close(() => {
    process.exit(0);
  });
};

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
