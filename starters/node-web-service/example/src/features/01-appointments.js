// @ts-check
import { csvFile, field, HttpError, readFields, reply, validationError } from '../../lib/service.js';

const APPOINTMENTS_SQL = `
CREATE TABLE appointments (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT,
  email TEXT,
  wish TEXT NOT NULL,
  done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)),
  created_at INTEGER NOT NULL,
  CHECK (phone IS NOT NULL OR email IS NOT NULL)
) STRICT;
CREATE INDEX appointments_open ON appointments (done, created_at);`;

const COLUMNS = 'id, name, phone, email, wish, done, created_at';
const PAGE_SIZE = 50;

/** @type {{ migrations: string[], routes: import('../../lib/features.js').AddRoutes, pages: object[] }} */
export const feature = {
  migrations: [APPOINTMENTS_SQL],
  pages: [
    { address: '/', title: 'Ask for an appointment' },
    { address: '/admin.html', title: 'Appointment requests', owner: true },
  ],

  routes({ router, db, limiter, now }, env) {
    const perVisitor = limiter('appointment requests', { max: 5, windowMs: 60 * 60_000 });

    router.post('/api/appointments', ({ body, ip }) => {
      const input = readFields(body, {
        name: field.text({ max: 100 }),
        phone: field.phone({ optional: true, country: env.DEFAULT_COUNTRY }),
        email: field.email({ optional: true }),
        wish: field.text({ max: 1000, multiline: true }),
      });
      if (!input.phone && !input.email) {
        throw validationError({ phone: 'Please enter a phone number or an e-mail address, so that we can answer.' });
      }
      perVisitor(ip);
      db.run('INSERT INTO appointments (name, phone, email, wish, created_at) VALUES (?, ?, ?, ?, ?)',
        input.name, input.phone, input.email, input.wish, now());
      return reply(201, { received: true });
    });

    router.admin('GET', '/api/admin/appointments', ({ query }) => {
      const { page } = readFields(query, { page: field.integer({ min: 1, max: 100_000, optional: true }) });
      const total = db.get('SELECT COUNT(*) AS n FROM appointments')?.n;
      const appointments = db.all(`SELECT ${COLUMNS} FROM appointments ORDER BY done, created_at DESC, id DESC
        LIMIT ? OFFSET ?`, PAGE_SIZE, ((page ?? 1) - 1) * PAGE_SIZE);
      return { appointments, total, pages: Math.max(1, Math.ceil(total / PAGE_SIZE)) };
    });

    router.admin('PATCH', '/api/admin/appointments/:id', ({ params, body }) => {
      const { id } = readFields(params, { id: field.integer({ min: 1 }) });
      const { done } = readFields(body, { done: field.yesNo() });
      const { changes } = db.run('UPDATE appointments SET done = ? WHERE id = ?', done, id);
      if (changes === 0) throw new HttpError(404, 'This request does not exist any more. Please load the list again.');
      return { id, done };
    });

    router.admin('GET', '/api/admin/appointments.csv', () => {
      const rows = db.all(`SELECT ${COLUMNS} FROM appointments ORDER BY id`);
      return csvFile('appointments.csv', [
        ['Number', 'Received', 'Name', 'Phone', 'E-mail', 'Wish', 'Done'],
        ...rows.map((r) => [r.id, new Date(r.created_at), r.name, r.phone, r.email, r.wish, r.done ? 'yes' : 'no']),
      ]);
    });
  },
};
