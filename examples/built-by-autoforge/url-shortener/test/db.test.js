import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  initDb,
  createLink,
  getLinkByCode,
  incrementClicks,
  getAllLinks
} from "../src/db.js";

test("database initialization and link operations", async (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "db-test-"));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const db = initDb(tmpDir);

  await t.test("createLink and getLinkByCode", () => {
    const code = "ABC123";
    const url = "https://example.com";
    const created = createLink(db, { code, url });

    assert.equal(created.code, code);
    assert.equal(created.url, url);
    assert.equal(created.clicks, 0);
    assert.ok(created.created_at);

    const fetched = getLinkByCode(db, code);
    assert.deepEqual(fetched, created);
  });

  await t.test("getLinkByCode returns null for unknown code", () => {
    const res = getLinkByCode(db, "ZZZ999");
    assert.equal(res, null);
  });

  await t.test("incrementClicks increases click count", () => {
    const code = "CLK123";
    createLink(db, { code, url: "https://click.test" });

    let link = getLinkByCode(db, code);
    assert.equal(link.clicks, 0);

    incrementClicks(db, code);
    link = getLinkByCode(db, code);
    assert.equal(link.clicks, 1);

    incrementClicks(db, code);
    link = getLinkByCode(db, code);
    assert.equal(link.clicks, 2);
  });

  await t.test("getAllLinks returns links in descending order of created_at", () => {
    // Clear or add distinctive links
    const code1 = "FIRST1";
    const code2 = "SECND2";
    
    createLink(db, { code: code1, url: "https://first.com" });
    // Small sleep or rely on sequence/timestamp
    createLink(db, { code: code2, url: "https://second.com" });

    const all = getAllLinks(db);
    assert.ok(all.length >= 2);
    
    // Find our test links indices
    const idx1 = all.findIndex((l) => l.code === code1);
    const idx2 = all.findIndex((l) => l.code === code2);

    assert.ok(idx2 < idx1, "Newer link should appear before older link");
  });
});
