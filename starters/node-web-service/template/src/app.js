// @ts-check
/**
 * Puts the features together: every file src/features/NN-name.js, in order of its number. This file is part of the
 * foundation: a new feature is a new file in src/features/, and nothing is changed here. See docs/FOUNDATION.md.
 */
import { serveFeatures } from '../lib/features.js';

/** @param {{ dataDir: string, env: Record<string, string | undefined> }} options @returns the server, not listening */
export const createApp = ({ dataDir, env }) => serveFeatures({ dataDir, env });
