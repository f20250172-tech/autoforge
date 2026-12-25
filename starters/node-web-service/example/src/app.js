// @ts-check
import { createService } from '../lib/service.js';
import { addAppointmentRoutes, APPOINTMENTS_SQL } from './appointments.js';

/** @param {{ dataDir: string, env: Record<string, string | undefined> }} options */
export function createApp({ dataDir, env }) {
  const service = createService({ dataDir, env, admin: true, migrations: [APPOINTMENTS_SQL] });
  addAppointmentRoutes(service, env);
  return service.server;
}
