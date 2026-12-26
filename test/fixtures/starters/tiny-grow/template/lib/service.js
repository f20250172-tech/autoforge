import http from 'node:http';
import { openDatabase } from './database.js';

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function createService({ dataDir, env, features }) {
  const db = openDatabase(dataDir, [], Date.now(), () => {}, features);
  const routes = [{ method: 'GET', pattern: '/healthz', admin: false, handler: () => ({ ok: true }) }];
  const add = (method) => (pattern, handler) => routes.push({ method, pattern, admin: false, handler });
  const service = { db, now: () => Date.now(), router: { get: add('GET'), post: add('POST') } };
  for (const feature of features) await feature.routes?.(service, env);

  const server = http.createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const parts = new URL(req.url, 'http://localhost').pathname.split('/');
    const found = routes.find(({ method, pattern }) => {
      const wanted = pattern.split('/');
      return method === req.method && wanted.length === parts.length && wanted.every((part, i) => part.startsWith(':') || part === parts[i]);
    });
    if (!found) return send(404, { error: 'not found' });
    const params = Object.fromEntries(found.pattern.split('/').flatMap((part, i) => (part.startsWith(':') ? [[part.slice(1), parts[i]]] : [])));
    let status = 200;
    let value;
    try {
      let text = '';
      for await (const chunk of req) text += chunk;
      value = await found.handler({ params, body: text === '' ? {} : JSON.parse(text) }) ?? {};
    } catch (err) {
      status = err.status ?? 500;
      value = { error: status === 500 ? 'server error' : err.message };
      if (status === 500) console.error(err);
    }
    server.onAnswer?.({ method: found.method, pattern: found.pattern, status, value });
    send(status, value);
  });
  server.routes = () => routes.map(({ method, pattern, admin }) => ({ method, pattern, admin }));
  server.on('close', () => db.close());
  return server;
}
