// @ts-check
/** WhatsApp routes: connection, outbox, test message, simulator and linking a phone (SPEC §5, §8). */
import { HttpError } from '../util.js';
import { audit, Fields, readId, readListQuery } from './admin-util.js';

/** @typedef {import('../app.js').App} App */

const FILTERS = Object.freeze({
  status: ['queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'simulated', 'received'],
  direction: ['in', 'out'],
  purpose: ['owner_alert', 'customer_update', 'chat_reply', 'test', 'inbound'],
});

/** @param {App} app @param {import('./admin-util.js').AdminRoutes} routes */
export function register(app, routes) {
  routes.get('whatsapp/status', () => {
    const settings = app.settings.effective('whatsapp');
    return {
      ...app.services.whatsapp.status(),
      ownerNumber: settings.ownerNumber,
      autoReply: settings.autoReply,
      // Needed to set up the notifications in Meta's app dashboard.
      webhook: { url: `${app.publicUrl}/webhooks/whatsapp`, signed: settings.cloudAppSecret !== '' },
    };
  });

  routes.get('whatsapp/messages', (ctx) => {
    const query = readListQuery(ctx, FILTERS);
    const phone = (ctx.query.get('phone') ?? '').slice(0, 60);
    return app.services.whatsapp.listMessages({ ...query, ...(phone ? { phone } : {}) });
  });

  routes.post('whatsapp/test', async (ctx) => {
    const message = await app.services.notify.sendTest();
    audit(app, ctx, 'whatsapp.test', `wa_message:${message.id}`);
    return { message };
  });

  routes.post('whatsapp/simulate-inbound', async (ctx) => {
    const fields = new Fields(await ctx.readJson());
    const input = {
      from: fields.text('from', { max: 60, required: 'Enter a phone number with country code.' }),
      text: fields.text('text', { max: 4000, multiline: true, required: 'Enter a message.' }),
      name: fields.text('name', { max: 120 }),
    };
    fields.done();
    if (app.services.whatsapp.status().driver !== 'mock') {
      throw new HttpError(409, 'Messages can be simulated only in demo mode. A real WhatsApp connection is active.');
    }
    const { route, message, conversationId, answered } = await app.services.whatsapp.simulateInbound(input);
    audit(app, ctx, 'whatsapp.simulated', message ? `wa_message:${message.id}` : '');
    return { route, message, conversationId, answered };
  });

  routes.post('whatsapp/retry/:id', (ctx) => {
    const id = readId(ctx);
    const message = app.services.whatsapp.retry(id);
    audit(app, ctx, 'whatsapp.retry', `wa_message:${id}`);
    return { message };
  });

  routes.post('whatsapp/pair', async (ctx) => {
    const fields = new Fields(await ctx.readJson());
    const phone = fields.text('phone', { max: 60, required: 'Enter the number of the WhatsApp account.' });
    fields.done();
    const { code } = await app.services.whatsapp.pair({ phone });
    audit(app, ctx, 'whatsapp.pair');
    return { code };
  });

  routes.post('whatsapp/logout', async (ctx) => {
    await app.services.whatsapp.logout();
    audit(app, ctx, 'whatsapp.logout');
    return { ok: true };
  });

  routes.post('whatsapp/reconnect', async (ctx) => {
    await app.services.whatsapp.restart();
    audit(app, ctx, 'whatsapp.reconnect');
    return app.services.whatsapp.status();
  });
}
