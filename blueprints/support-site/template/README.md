# Your website with customer support

A complete website for a small business that runs on your own computer or on a server:

- **Website** with your offerings, prices, questions and answers, a request and order form, and order tracking.
- **Chat** on every page. It greets visitors, answers by itself and calls you when somebody wants a person.
- **WhatsApp** alerts for you, and confirmations and order updates for customers who agreed to them.
- **Admin page** for chats, enquiries, orders, customers and settings.
- **Database** with every visitor, chat, enquiry and order, in one file that belongs to you.

It starts in **demo mode**: everything works, but WhatsApp messages are only shown in the admin page and not sent.

## Start in 5 minutes

1. Install **Node.js** (the version called "LTS") from <https://nodejs.org>. Version 22.16 or newer (except 23) is needed.
2. Start the site:
   - **Windows:** open the folder `deploy` and double-click `start.bat`.
   - **macOS and Linux:** open a terminal in this folder and type `sh deploy/start.sh`.
3. The window shows your **admin password once**. Write it down.
4. Open <http://localhost:8080> to see the site and <http://localhost:8080/admin/> to sign in (user name `admin`).

The site runs as long as the window is open. Press Ctrl+C there to stop it.

Nothing needs to be installed besides Node.js. Prefer Docker? See [docs/DEPLOY.md](docs/DEPLOY.md#docker).

At this point only you can see the site. [docs/DEPLOY.md](docs/DEPLOY.md) shows how to put it on the internet.

### If it does not start

| Message | What to do |
|---|---|
| `Port 8080 is already in use` | The site is already running in another window, or another program uses the port. Close it, or write another number behind `PORT=` in `.env`. |
| `Node.js 22.16 or newer is needed` | Install the current LTS version from <https://nodejs.org>. |
| `The site configuration has … problem(s)` | The list below it names each wrong place in `site.config.json`. |
| `is not valid JSON` | A comma or a quotation mark is missing in `site.config.json`, usually just before the place it names. |

## Where things are

| File or folder | What it is |
|---|---|
| `site.config.json` | All texts, prices and colours of the website |
| `.env` | Technical settings and passwords. Made at the first start. Keep it private |
| `.env.example` | Explains every line of `.env` |
| `data/` | Your data: the database `site.db`, backups, the WhatsApp session. Keep it private |
| `deploy/` | Start files and files for servers and hosting services |
| `docs/` | The guides listed below |
| `server.js`, `src/`, `public/`, `admin/`, `scripts/` | The program |

## Change the content

Open `site.config.json` with a text editor (Notepad, TextEdit in plain-text mode, or a code editor), change the text
between the quotation marks, save, and restart the site.

| Section | What it controls |
|---|---|
| `business` | Name, description, contact details, opening hours, currency. `whatsappNumber` (country code first, digits only) shows "WhatsApp" buttons on the site |
| `brand` | Colours as `#rrggbb`, and the name in the header |
| `hero` | The large text at the top of the home page |
| `offerings` | 1–12 products or services. `key` is a short name made of `a–z`, `0–9` and `-`; do not change it later. `priceFrom` is a number without currency sign |
| `process` | The "how it works" steps |
| `testimonials` | What customers said: `{ "quote": "…", "name": "…", "role": "…" }`. Only use real ones |
| `faq` | Questions and answers. The chat uses them too |
| `orderStages` | The steps of an order and the message customers get for each. `{code}`, `{name}`, `{business}`, `{status}` and `{link}` are filled in |
| `chat` | Name of the assistant, greeting, suggested questions |
| `notifications` | Which events send a message to you and to customers |
| `legal` | The sentence next to the consent box, and the contact on the privacy page |

Leave the `key` of an order stage alone once there are orders: the orders refer to it. Its `label` may change at any time.

**Before you publish**, replace the sample business with your own, and read the page `/privacy` of your site: it must
describe what you really do, and which rules apply depends on your country.

## Daily work

[docs/ADMIN.md](docs/ADMIN.md) explains the admin page: answering chats, turning enquiries into orders, updating
customers, and the commands you can send from your phone.

[docs/WHATSAPP.md](docs/WHATSAPP.md) explains how to send real WhatsApp messages, what it costs and what is allowed.

## Commands

Type these in a terminal in this folder. On Windows: open the folder in Explorer, click into the address bar, type `cmd`
and press Enter.

| Command | What it does |
|---|---|
| `npm start` | Starts the site (without the first-start help) |
| `npm run set-password` | Sets a new admin password, also when you forgot the old one |
| `npm run backup` | Makes a backup in `data/backups`; safe while the site is running |
| `npm run tunnel` | Starts the site with a temporary public address ([more](docs/DEPLOY.md#your-own-computer-and-a-tunnel)) |
| `npm run smoke` | Tries out the whole site with test data in a temporary folder and reports what works |
| `npm test` | Runs all automatic tests |

## Backups

The site makes a backup by itself every day while it is running: one complete file such as
`data/backups/site-20261225-180000.db`, of which the newest 7 are kept. `npm run backup` and the button on the admin page
make one at once. A backup on the same computer does not help when the computer breaks, so copy the
newest file to another device or a cloud storage regularly. It contains personal data of your customers: keep it private.

Also keep copies of `.env` and `site.config.json`. [How to restore a backup](docs/DEPLOY.md#restore-a-backup).

## Update to a new version

1. Make a backup and stop the site.
2. Put the new files over the old ones, but **keep your own** `site.config.json`, `.env` and the folder `data`.
3. Start the site. The database is adapted by itself. Do not go back to an older version afterwards, unless you also
   restore the backup from before the update.
4. Run `npm run smoke`.

Update Node.js itself a few times a year too.
