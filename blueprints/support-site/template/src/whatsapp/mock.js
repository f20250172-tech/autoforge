// @ts-check
/**
 * Default driver: nothing leaves this computer. Messages end as `simulated`, so the whole site can be tried out before
 * a WhatsApp account exists; the admin page can play the customer's side (`simulateInbound`).
 */
import { newId } from '../util.js';

/** @returns {import('./outbox.js').WaDriver} */
export function createMockDriver() {
  return {
    name: 'mock',
    maxTextLength: 4096,
    paced: false,
    async start() {},
    async stop() {},
    status: () => ({
      state: 'ready',
      detail: 'Demo mode: messages are only recorded here, nothing is sent to WhatsApp.',
      canReceive: true,
    }),
    async send() {
      return { providerId: newId('mock'), status: 'simulated' };
    },
  };
}
