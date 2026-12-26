import fs from 'node:fs';
import path from 'node:path';

const FOLDER = path.join(import.meta.dirname, '..', 'src', 'features');

/** The features of the project, in order of their number. */
export async function loadFeatures() {
  const names = fs.existsSync(FOLDER) ? fs.readdirSync(FOLDER).sort() : [];
  const loaded = [];
  for (const name of names) {
    const { feature } = await import(new URL(`../src/features/${name}`, import.meta.url).href);
    if (!feature) throw new TypeError(`src/features/${name} must export feature`);
    loaded.push({ number: name.slice(0, 2), file: `src/features/${name}`, migrations: [], ...feature });
  }
  return loaded;
}
