// @ts-check
/**
 * Who works on a run. The name of a worker holds the computer and the process, so that anybody on this computer can see
 * at once that a process was killed. Without that a run counts as working until its heartbeat is a minute old.
 */
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import { processExists } from '../core/proc.js';

/** The name under which this process works on runs; another one each time it is called. */
export const newWorkerName = () => `${hostname()}:${process.pid}:${randomBytes(4).toString('hex')}`;

/**
 * The process that a run belongs to, as far as this computer can tell.
 * @param {unknown} name as it is stored with the run
 * @returns {{ pid: number, isAlive: boolean } | null} null for a worker of another computer or an unreadable name
 */
export function workerOf(name) {
  const [, host, pid] = /^(.*):(\d+):[0-9a-f]+$/.exec(String(name ?? '')) ?? [];
  return host === hostname() ? { pid: Number(pid), isAlive: processExists(Number(pid)) } : null;
}
