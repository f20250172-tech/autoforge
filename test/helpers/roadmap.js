// @ts-check
/** A roadmap folder as it is shipped with AutoForge, for tests that need one. */
import fs from 'node:fs';
import path from 'node:path';

/**
 * Write `roadmaps/<name>/` below `root`. An item gets the folder `<key>`, the capability `<key>-tool` and the title of
 * its key in capitals, so that a test sees which of the three it is looking at.
 * @param {string} root
 * @param {{ name?: string, items?: string[], maxAttempts?: number, retryAfterHours?: number, version?: string }} [options]
 *   `version`: of every kit
 */
export function writeRoadmap(
  root,
  { name = 'tools', items = ['one', 'two', 'three'], maxAttempts = 3, retryAfterHours = 12, version = '1.0.0' } = {},
) {
  const dir = path.join(root, 'roadmaps', name);
  fs.mkdirSync(dir, { recursive: true });
  const roadmap = { name, title: `Tools of ${name}`, maxAttempts, retryAfterHours, items };
  fs.writeFileSync(path.join(dir, 'roadmap.json'), JSON.stringify(roadmap));
  for (const key of items) {
    fs.mkdirSync(path.join(dir, key), { recursive: true });
    const manifest = {
      name: `${key}-tool`,
      version,
      kind: 'tool',
      title: key.toUpperCase(),
      description: `Finds ${key}.`,
    };
    fs.writeFileSync(path.join(dir, key, 'item.json'), JSON.stringify({ manifest, spec: {}, plan: {}, facts: '' }));
  }
}

/**
 * Put a capability into the database as if it had been installed.
 * @param {import('../../src/types.js').Db} db @param {string} name @param {'active' | 'disabled' | 'superseded'} [status]
 * @param {{ version?: string, kit?: string }} [from] `kit`: the one it was built from
 */
export function installCapability(db, name, status = 'active', { version = '1.0.0', kit } = {}) {
  db.run(
    `INSERT INTO capabilities (name, version, kind, dir, manifest, status, origin, installed_at)
     VALUES (?, ?, 'tool', '', '{}', ?, ?, 0)
     ON CONFLICT (name, version) DO UPDATE SET status = excluded.status, origin = excluded.origin`,
    [name, version, status, JSON.stringify(kit ? { kit } : {})],
  );
}
