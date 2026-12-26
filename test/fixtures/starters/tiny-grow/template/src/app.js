import { loadFeatures } from '../lib/features.js';
import { createService } from '../lib/service.js';

export async function createApp({ dataDir, env = {} }) {
  return createService({ dataDir, env, features: await loadFeatures() });
}
