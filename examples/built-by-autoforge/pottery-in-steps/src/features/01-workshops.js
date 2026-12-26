import { field, readFields, validationError } from '../../lib/service.js';

const SQL_DATES = `CREATE TABLE workshop_dates (
  id INTEGER PRIMARY KEY,
  slot INTEGER NOT NULL UNIQUE,
  label TEXT,
  capacity INTEGER NOT NULL DEFAULT 8,
  created_at INTEGER NOT NULL
) STRICT;`;

const SQL_SIGNUPS = `CREATE TABLE signups (
  id INTEGER PRIMARY KEY,
  slot INTEGER NOT NULL REFERENCES workshop_dates(slot),
  name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  created_at INTEGER NOT NULL
) STRICT;`;

export const feature = {
  migrations: [SQL_DATES, SQL_SIGNUPS],
  pages: [
    { address: '/', title: 'Pottery Workshop' },
    { address: '/admin/dates.html', title: 'Workshop Dates', owner: true },
  ],
  routes({ router, db, now }) {
    router.get('/api/workshops', () => {
      return db.all(`
        SELECT id, slot, label, capacity,
        (capacity - (SELECT COUNT(*) FROM signups s WHERE s.slot = wd.slot)) as remaining
        FROM workshop_dates wd
        WHERE label IS NOT NULL AND label != ''
        ORDER BY slot ASC
      `);
    });

    router.admin('GET', '/api/admin/dates', () => {
      const rows = db.all('SELECT slot, label FROM workshop_dates ORDER BY slot ASC');
      return [1, 2, 3].map((slot) => {
        const row = rows.find((r) => r.slot === slot);
        return { slot, label: row ? row.label : null };
      });
    });

    router.admin('POST', '/api/admin/dates', ({ body }) => {
      const fields = readFields(body, {
        label1: field.text({ max: 200, optional: true }),
label2: field.text({ max: 200, optional: true }),
        label3: field.text({ max: 200, optional: true }),
      });

      db.tx(() => {
        const labels = [fields.label1, fields.label2, fields.label3];
        for (let i = 0; i < 3; i++) {
          const slot = i + 1;
          const label = labels[i];
          const existing = db.get('SELECT label FROM workshop_dates WHERE slot = ?', slot);

          if (!label && existing && existing.label) {
            const count = db.get('SELECT COUNT(*) as c FROM signups WHERE slot = ?', slot).c;
            if (count > 0) {
              throw validationError({ [`label${slot}`]: 'Cannot clear a slot with existing sign-ups.' });
            }
          }

          if (existing) {
            db.run('UPDATE workshop_dates SET label = ? WHERE slot = ?', label, slot);
          } else {
            db.run('INSERT INTO workshop_dates (slot, label, capacity, created_at) VALUES (?, ?, 8, ?)', slot, label, now());
          }
        }
      });
    });
  },
};
