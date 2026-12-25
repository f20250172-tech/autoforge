import http from 'node:http';

export function createService({ routes }) {
  return http.createServer(async (req, res) => {
    const send = (status, value) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(value));
    };
    const key = `${req.method} ${new URL(req.url ?? '/', 'http://localhost').pathname}`;
    if (key === 'GET /healthz') return send(200, { ok: true });
    if (!Object.hasOwn(routes, key)) return send(404, { error: 'not found' });
    let text = '';
    for await (const chunk of req) text += chunk;
    let body = null;
    try {
      body = text === '' ? null : JSON.parse(text);
    } catch {
      return send(400, { error: 'the body is not JSON' });
    }
    return send(200, callRoute(routes[key], body));
  });
}

export function callRoute(route, body) {
  const value = route(body);
  if (value === null || typeof value !== 'object') throw new TypeError('a route must return an object');
  return value;
}
