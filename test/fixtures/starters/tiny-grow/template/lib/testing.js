import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const RECORD = process.env.TEST_RECORD;
delete process.env.TEST_RECORD;
const isFoundation = (process.argv[1] ?? '').includes(`${path.sep}foundation${path.sep}`);

function fieldsOf(value) {
  if (Array.isArray(value)) return value.length === 0 ? '[]' : `[${fieldsOf(value[0])}]`;
  return value && typeof value === 'object' ? `{ ${Object.keys(value).join(', ')} }` : '';
}

/** Start the service on a free port with an empty database. With TEST_RECORD, every answer leaves a line there. */
export async function startTestService(createApp) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-'));
  const server = await createApp({ dataDir, env: {} });
  if (RECORD && !isFoundation) {
    fs.mkdirSync(RECORD, { recursive: true });
    server.onAnswer = ({ method, pattern, status, value }) => fs.appendFileSync(
      path.join(RECORD, `${process.pid}.jsonl`), `${JSON.stringify({ method, pattern, status, fields: fieldsOf(value) })}\n`);
  }
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    dataDir,
    routes: server.routes,
    async request(method, address, { body } = {}) {
      const res = await fetch(base + address, { method, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      return { status: res.status, text, json: JSON.parse(text) };
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    },
  };
}
