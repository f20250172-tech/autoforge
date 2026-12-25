export async function parseJsonBody(req, limit = 100 * 1024) {
  let size = 0;
  const chunks = [];

  for await (const chunk of req) {
    const bufferChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bufferChunk.length;
    if (size > limit) {
      throw new Error("Payload size limit exceeded");
    }
    chunks.push(bufferChunk);
  }

  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) {
    throw new Error("Empty body");
  }

  return JSON.parse(raw);
}
