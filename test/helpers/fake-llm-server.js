// @ts-check
/**
 * A local stand-in for an OpenAI-compatible gateway (FreeLLMAPI shape) with scriptable behaviour and fault
 * injection. Used to exercise the real HTTP client end to end without any network.
 */
import http from 'node:http';

/**
 * @typedef {object} FakeReply
 * @property {number} [status]
 * @property {Record<string, string>} [headers]
 * @property {unknown} [json] plain JSON response body
 * @property {string} [text] assistant text (builds a normal completion, streamed when the request asked for it)
 * @property {string[]} [chunks] explicit stream deltas (overrides `text` for streaming)
 * @property {string} [finishReason]
 * @property {boolean} [noDone] end the stream without the [DONE] frame and without a finish reason
 * @property {unknown} [streamError] emit this error object as a frame after the first delta
 * @property {number} [stallMs] wait this long before answering (after headers for streams)
 * @property {boolean} [destroy] drop the connection without answering
 * @property {boolean} [keepAlive] send `: keepalive` comments between deltas
 * @property {string} [routedVia]
 */

/**
 * @param {(body: any, req: http.IncomingMessage) => FakeReply | Promise<FakeReply>} [handler]
 */
export async function startFakeLlmServer(handler) {
  /** @type {Array<{ method: string, url: string, headers: http.IncomingHttpHeaders, body: any }>} */
  const requests = [];
  let current = handler ?? (() => ({ text: 'ok' }));
  /** @type {Set<import('node:net').Socket>} */
  const sockets = new Set();

  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    /** @type {any} */
    let body = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }
    requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body });

    if (req.method === 'GET' && (req.url ?? '').includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: [
            { id: 'auto' },
            { id: 'gemini-test', execution_status: 'ready', context_window: 100000, supports_tools: true, platforms: ['google'] },
            { id: 'llama-test', execution_status: 'ready', context_window: 32000, supports_tools: false, platforms: ['groq'] },
          ],
        }),
      );
      return;
    }

    const reply = await current(body, req);
    if (reply.destroy) {
      req.socket.destroy();
      return;
    }
    const status = reply.status ?? 200;
    const baseHeaders = { ...(reply.routedVia ? { 'X-Routed-Via': reply.routedVia } : {}), ...(reply.headers ?? {}) };
    if (reply.json !== undefined) {
      if (reply.stallMs) await new Promise((r) => setTimeout(r, reply.stallMs));
      res.writeHead(status, { 'Content-Type': 'application/json', ...baseHeaders });
      res.end(JSON.stringify(reply.json));
      return;
    }
    const text = reply.text ?? '';
    const finish = reply.finishReason ?? 'stop';
    if (!body?.stream) {
      if (reply.stallMs) await new Promise((r) => setTimeout(r, reply.stallMs));
      res.writeHead(status, { 'Content-Type': 'application/json', ...baseHeaders });
      res.end(
        JSON.stringify({
          id: 'cmpl-1',
          model: body?.model,
          choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: finish }],
          usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
        }),
      );
      return;
    }
    res.writeHead(status, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', ...baseHeaders });
    /** @param {unknown} obj */
    const frame = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);
    const chunks = reply.chunks ?? (text.match(/[\s\S]{1,7}/g) ?? []);
    let first = true;
    for (const piece of chunks) {
      if (reply.keepAlive) res.write(': keepalive\n\n');
      frame({ id: 'cmpl-1', model: body.model, choices: [{ index: 0, delta: { content: piece } }] });
      if (first && reply.stallMs) await new Promise((r) => setTimeout(r, reply.stallMs));
      if (first && reply.streamError) {
        frame({ error: reply.streamError });
        res.end();
        return;
      }
      first = false;
    }
    if (reply.noDone) {
      res.end();
      return;
    }
    frame({ id: 'cmpl-1', model: body.model, choices: [{ index: 0, delta: {}, finish_reason: finish }] });
    frame({ id: 'cmpl-1', model: body.model, choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } });
    res.write('data: [DONE]\n\n');
    res.end();
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const address = /** @type {import('node:net').AddressInfo} */ (server.address());
  const origin = `http://127.0.0.1:${address.port}`;

  return {
    origin,
    baseUrl: `${origin}/v1`,
    requests,
    /** @param {(body: any, req: http.IncomingMessage) => FakeReply | Promise<FakeReply>} fn */
    setHandler(fn) {
      current = fn;
    },
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}
