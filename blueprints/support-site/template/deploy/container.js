// @ts-check
/**
 * Entry point of the Docker image. The site itself never runs as root.
 *
 * Hosting services mount the data disk as a folder that belongs to root. So when the container starts as root, this
 * file hands the folder to the unprivileged user of the image, gives up root for good and only then starts the site,
 * in the same process, which therefore receives the stop signal of Docker directly. Started as another user
 * (`docker run --user node`), it changes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';

const USER = 'node';
const UID = 1000;

/** @param {string} target @param {number} uid @param {number} gid */
function handOver(target, uid, gid) {
  const stat = fs.lstatSync(target);
  if (stat.uid !== uid || stat.gid !== gid) fs.lchownSync(target, uid, gid);
  if (!stat.isDirectory()) return;
  for (const name of fs.readdirSync(target)) {
    // Belongs to the file system of a mounted disk and is for root only.
    if (name !== 'lost+found') handOver(path.join(target, name), uid, gid);
  }
}

if (process.getuid?.() === 0) {
  const dataDir = path.resolve(process.env.DATA_DIR || './data');
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    handOver(dataDir, UID, UID);
  } catch (err) {
    // Some network disks do not know owners. Whether the site can write there shows when it opens the database.
    console.error(`Could not change the owner of ${dataDir}: ${err instanceof Error ? err.message : err}`);
  }
  try {
    process.initgroups?.(USER, UID);
    process.setgid?.(UID);
    process.setuid?.(UID);
  } catch (err) {
    console.error(`Could not give up root rights: ${err instanceof Error ? err.message : err}`);
    process.exit(1);
  }
}

await import('../server.js');
