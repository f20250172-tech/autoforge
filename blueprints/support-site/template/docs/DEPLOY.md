# Putting the site on the internet

Offers and prices in this guide were checked on the providers' own pages in **December 2026**. They change often, so check
the provider's current terms before you rely on them.

- [Which way?](#which-way)
- [Security checklist](#security-checklist-before-you-go-public)
- [Your own computer and a tunnel](#your-own-computer-and-a-tunnel)
- [Keep it running](#keep-it-running)
- [Docker](#docker)
- [Fly.io](#flyio)
- [Railway](#railway)
- [An always-free virtual server](#an-always-free-virtual-server)
- [Your own domain with Caddy](#your-own-domain-with-caddy)
- [PUBLIC_URL, TRUST_PROXY and https](#public_url-trust_proxy-and-https)
- [Backups](#backups)

## Which way?

The site is one program that runs all the time and keeps everything in one database file. So it needs a place that **runs
all the time** and has a **disk that keeps its files**. Most free hosting lacks one of the two.

| Way | Costs | Always on | Keeps data | Notes |
|---|---|---|---|---|
| Your computer + quick tunnel | free | while the computer is on | yes | No account. New address at every start: good for a demo |
| Your computer + named tunnel | free, plus a domain | while the computer is on | yes | Free Cloudflare account. The address stays |
| [Fly.io](#flyio) | $5 of usage a month free; this site uses about $4 | yes | yes | Needs a payment card. Above $5 the **whole** month is billed |
| [Railway](#railway) | $5 of usage a month free | **sleeps** after 5–10 quiet minutes | yes, 0.5 GB | No card needed. WhatsApp and summaries are late while it sleeps |
| [Oracle Cloud VM](#an-always-free-virtual-server) | "Always Free" | yes, but idle servers may be taken away | yes | For people who know Linux |
| Render, free plan | free | sleeps after 15 minutes | **no, everything is lost at each restart** | Not suitable. The paid plan with a disk is: `deploy/render.yaml` |

We found no host that is free without conditions, always on **and** keeps your files without a payment card. The honest
choices are:

- **Start:** your own computer with a tunnel.
- **A small business that wants no trouble:** Fly.io within the free amount, or any cheap server.

Do not use hosting made for "serverless" functions or static pages (Vercel, Netlify, GitHub Pages, Cloudflare Pages). The site
cannot run there.

**Run only one copy of the site at a time.** Two copies would answer customers twice.

## Security checklist before you go public

- [ ] The admin password is your own and long, and nobody else knows it. Change it under **Settings** or with
      `npm run set-password`.
- [ ] `PUBLIC_URL` is the `https://` address that visitors use.
- [ ] `TRUST_PROXY` fits what is in front of the site, and the admin page shows **your own** address under
      **Settings > Visitor address** ([why](#public_url-trust_proxy-and-https)).
- [ ] `.env`, the folder `data` and backups are private: not on GitHub, not in a shared folder, not sent by e-mail.
- [ ] The sample business in `site.config.json` is replaced, and you have read your own page `/privacy`.
- [ ] Node.js is a version that still gets security updates (an "LTS" version on <https://nodejs.org>). Update it a few times
      a year, and the operating system too.
- [ ] You have made a backup, copied it to another device, and [tried to restore it](#restore-a-backup) once.
- [ ] With the Meta Cloud API: `WA_CLOUD_APP_SECRET` is set.
- [ ] `npm run smoke` passes.

## Your own computer and a tunnel

A tunnel connects your computer to Cloudflare, which gives you an https address. You do not have to open anything in your
router.

### Quick tunnel (demo, no account)

1. Make sure the site is **not** running, open a terminal in the folder of the site and run `npm run tunnel`. If the free
   program `cloudflared` is missing, it shows how to install it.
2. The address `https://….trycloudflare.com` appears. Anybody can open it.
3. That is all: the command starts the site itself, already told its new address, so the links in WhatsApp and e-mail
   messages work. Ctrl+C closes the tunnel and stops the site.

If the site was running already, the command only opens the tunnel and tells you which two lines to put into `.env`.

Know the limits: the address is **a new one at every start** of the tunnel. Cloudflare allows at most 200 requests at the same
moment and does not carry live event streams (SSE) through quick tunnels, so the chat asks for new messages every few seconds
instead. Cloudflare means quick tunnels for testing, not for a real business. They do not work while a configuration file
`config.yml` exists in the folder `.cloudflared` of your user account.

### Named tunnel (the address stays)

You need a free Cloudflare account and a domain that is managed there. The domain itself costs money at a domain shop.

1. Add your domain to Cloudflare and follow the instructions there.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com/) open **Networking > Tunnels** and choose **Create Tunnel**.
3. Give it a name, choose your operating system, and run the command that Cloudflare shows on the computer of the site. It
   installs the tunnel as a service, which starts with the computer.
4. In the tunnel choose **Add route > Published application**. Enter a subdomain such as `shop`, choose your domain, and as
   **Service URL** enter `http://localhost:8080`.
5. In `.env` set `PUBLIC_URL=https://shop.example.com` (yours) and `TRUST_PROXY=1`, and restart the site.

The limits of quick tunnels do not apply: the live chat works normally.

## Keep it running

`deploy/start.bat` and `deploy/start.sh` run the site as long as the window is open. To start it with the computer, use one of
these. Each file explains its steps at the top. Switch off sleep mode in the energy settings of the computer too.

| System | File |
|---|---|
| Windows, macOS, Linux with pm2 | [deploy/ecosystem.config.cjs](../deploy/ecosystem.config.cjs) |
| Linux (systemd) | [deploy/support-site.service](../deploy/support-site.service) |
| macOS (launchd) | [deploy/com.support-site.plist](../deploy/com.support-site.plist) |
| Anything with Docker | see below; the container starts again by itself |

On Windows without extra programs: press Windows+R, type `shell:startup`, press Enter, and put a **shortcut** to
`deploy\start.bat` into this folder. The site then starts when you sign in.

## Docker

With [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker on a server:

```
docker compose up -d --build
docker compose logs
```

The second command shows the admin password after the first start, unless you set one in `.env`. The site is at
<http://localhost:8080>. A tunnel on the same computer works as described above.

- **Settings:** the file `.env` is optional, but when it exists it is used. `PORT` chooses the port on your computer. Put
  values that contain `$` in 'single quotes', because Docker replaces `$NAME` otherwise. After a change run
  `docker compose up -d` again.
- **Content:** after a change in `site.config.json` run `docker compose restart`.
- **Data** lives in a Docker volume and survives updates. `docker compose down` keeps it. **`docker compose down -v` deletes
  it.**
- **New admin password:** `docker compose exec site node scripts/set-admin-password.js`

Without Compose, never forget the volume, or the data disappears with the container:

```
docker build -t support-site .
docker run -d --name support-site --restart unless-stopped -p 127.0.0.1:8080:8080 -v site-data:/data support-site
```

## Fly.io

Facts from Fly's [free plan](https://docs.fly.io/about/free-plan) and [price list](https://docs.fly.io/about/pricing):

- Without a payment card you get $1 once, for 7 days, and machines stop after 5 minutes. That is enough to look at it, not
  more.
- **With a card, $5 of usage a month is free.** One small machine that is always on (512 MB, $3.69 a month in the cheapest
  regions) and a 1 GB disk ($0.15) stay below that. Traffic is extra ($0.02 per GB in North America and Europe).
- **When you go above $5, the whole month is billed**, not only the part above. Fly sends an e-mail when $1 is left. Look at the
  page *Billing* now and then, and run nothing else in the same account.

Steps:

1. [Install flyctl](https://docs.fly.io/flyctl/install), then run `fly auth signup` (or `fly auth login`).
2. Copy `deploy/fly.toml` into the main folder of the site, next to `Dockerfile`.
3. Choose a name that nobody else uses: `fly apps create my-shop-name`
4. Open `fly.toml` and replace both `CHANGE-ME` with this name. Choose a [region](https://docs.fly.io/reference/regions) near
   your customers if you like; the prices differ.
5. Create the disk in the same region: `fly volumes create site_data --region iad --size 1`
6. Set the admin password: `fly secrets set ADMIN_PASSWORD='a long password of yours'`
7. Upload the site: `fly deploy --ha=false`. The last part matters: without it Fly starts two copies.
8. Open `https://my-shop-name.fly.dev`.

After a change in `site.config.json` repeat step 7. Other settings from `.env` go to `fly secrets set NAME=value`, or into the
admin page. The file `.env` on your computer is not uploaded.

Backup: `fly ssh console -C "env DATA_DIR=/data node /app/scripts/backup.js"` prints the name of the file, and
`fly ssh sftp get /data/backups/NAME` downloads it. Fly also takes a daily snapshot of the disk and keeps it for 5 days.

See the note about [visitor addresses](#visitor-addresses-on-flyio-and-railway).

## Railway

Facts from Railway's [free plan](https://docs.railway.com/pricing/free-plan): $5 of usage a month, no card, one disk of 0.5 GB,
0.5 GB of memory. When the $5 are used up, the site stops until the next month; nothing is billed. **The site sleeps after 5
to 10 minutes without outgoing traffic** and wakes up when somebody opens it. The first visitor waits a moment or sees an
error once. While it sleeps, no summaries and no waiting messages are sent, and messages from WhatsApp arrive late. A new
account begins with a 30-day trial. **Data of a trial is deleted 30 days after its credits end** if the account does not
continue, so download backups.

1. Put the folder into a **private** GitHub repository. The file `.gitignore` that comes with the site keeps your secrets
   (`.env`) and your data (`data/`) on your computer; do not remove these lines from it.

2. On <https://railway.com> create a project from this repository. Railway finds the `Dockerfile` by itself.
3. Right-click the empty area of the project, create a **volume**, connect it to the service, and enter the mount path
   `/data`. **Without this step all data is lost at every update.**
4. In the settings of the service open **Networking > Public Networking** and choose **Generate Domain** (port 8080).
5. Under **Variables** add:

   | Name | Value |
   |---|---|
   | `PORT` | `8080` |
   | `PUBLIC_URL` | the address from step 4, with `https://` |
   | `TRUST_PROXY` | `X-Real-IP` |
   | `ADMIN_PASSWORD` | a long password of yours |

Then check the [visitor address](#visitor-addresses-on-flyio-and-railway) on the admin page.

## An always-free virtual server

For people who are comfortable with a Linux terminal.

**Oracle Cloud** offers small servers under its
[Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm) terms, for example
two `VM.Standard.E2.1.Micro` with 1 GB of memory each. The site is satisfied with much less. But Oracle writes that it **may take
away idle servers**: those that used less than 20 % of the processor and network for 7 days, which a small website usually
does. Download backups regularly, and expect to be asked for a card at the sign-up.

**Google Cloud** has a free `e2-micro` server in three US regions, but its public IPv4 address is
[billed](https://cloud.google.com/vpc/network-pricing) ($0.005 per hour, about $3.65 a month). So it is not really free.

Steps, for any server with Ubuntu or Debian:

1. Install Node.js 22.13 or newer (<https://nodejs.org/en/download>) and copy the folder of the site to `~/support-site`.
2. Run `sh deploy/start.sh` once, write down the password, stop it with Ctrl+C.
3. Set up [deploy/support-site.service](../deploy/support-site.service).
4. Make it public with a [named tunnel](#named-tunnel-the-address-stays), which needs no open ports, or with
   [Caddy](#your-own-domain-with-caddy).

## Your own domain with Caddy

When the server can be reached from the internet on the ports 80 and 443, [Caddy](https://caddyserver.com) gets the https
certificate for your domain by itself. The steps are in [deploy/Caddyfile](../deploy/Caddyfile).

At home this also needs port forwarding in the router and an address that does not change. A tunnel is easier there.

## PUBLIC_URL, TRUST_PROXY and https

**`PUBLIC_URL`** is the address of your site as visitors type it, such as `https://shop.example.com`. The links in WhatsApp and
e-mail messages begin with it. When it is missing they point to `localhost` and work for nobody else.

**https** encrypts the connection. The site itself speaks only http; the tunnel, host or Caddy in front of it adds https. Do
not offer the site to the public without it: the admin password could be read on the way.

**`TRUST_PROXY`** decides where the site learns the address of a visitor, which it needs to slow down spammers and people who
guess passwords:

- `0` when visitors connect directly to the site, for example in your home network. With any other value anybody could
  claim another address.
- `1` behind one tunnel or proxy: a Cloudflare tunnel, Caddy, nginx. It adds the visitor's address and "https" to each
  request. With `0` all visitors would seem to come from the same computer and block each other, and the sign-in cookie would
  not be restricted to https.
- The **name of a header**, when your host puts the visitor's address into one: `Fly-Client-IP` on Fly.io, `X-Real-IP` on
  Railway, `CF-Connecting-IP` behind Cloudflare's proxy. Prefer this wherever the host documents such a header.
- `2` behind two proxies in a row that each add an address, when there is no such header. Count every proxy, also one
  inside your own network: the site takes exactly the entry that the outermost of them added and skips none.

**Check it:** sign in to the admin page and look at **Settings > Visitor address**. It shows the address the site sees for you.
That must be the address of your own device, as any "what is my IP" page shows it. If it shows an address of your host, or
the same address for everybody, the value is wrong: try the next one in the list above.

Keep `HOST=127.0.0.1` when the tunnel or Caddy runs on the same computer. Then nobody can go around it. `HOST=0.0.0.0` makes
the site visible to other devices in your network.

### Visitor addresses on Fly.io and Railway

These two hosts add an address of their own behind that of the visitor. With `TRUST_PROXY=1` the site would take that address
for everybody, and **all visitors would share the same limits**: 5 sign-in attempts a minute, 5 sent forms in 10 minutes and 20
chat messages a minute for the whole site. Both hosts pass the visitor's address in a header of their own, and both recommend
it for exactly this purpose (checked in December 2026):

- **Fly.io:** [`Fly-Client-IP`](https://docs.fly.io/networking/request-headers). `deploy/fly.toml` sets it already. If you
  put another proxy such as Cloudflare in front of Fly.io, use that proxy's header instead (`CF-Connecting-IP`).
- **Railway:** `X-Real-IP`, as in the steps above. Railway does not promise a fixed number of addresses in the usual
  forwarding header, so do not use a number there.

After the first start open **Settings > Visitor address** on the admin page and compare the address with your own.

## Backups

`npm run backup` writes a complete copy of the database to `data/backups` while the site is running, checks it, and keeps the
newest 7. With Docker: `docker compose exec site node scripts/backup.js`. The admin page has a button for it too.

To get it out of Docker: `docker compose cp site:/data/backups ./backups`

A backup helps only if it is somewhere else, so copy the newest file to another device or cloud storage every week. It contains
personal data: store it where only you can read it. Copy `.env` and `site.config.json` too.

Never copy `data/site.db` itself while the site is running. The newest changes are in the files next to it.

**A backup is made every day by itself** while the site is running. If the computer was off, the backup follows within an hour
after the next start. The newest 7 are kept, so you can go back up to a week. Nothing has to be set up for this.

### Restore a backup

This replaces everything that happened since the backup.

1. **Stop the site.**
2. In the folder `data` delete `site.db`, `site.db-wal` and `site.db-shm`. (Move them somewhere else if you are unsure.) The last
   two must not stay, or the database can be damaged.
3. Copy the backup into `data` and rename it to `site.db`.
4. Start the site and sign in. The passwords are those from the time of the backup.

With Docker, for a file that is still in the backup folder (replace `NAME`):

```
docker compose stop
docker compose run --rm site sh -c "rm -f /data/site.db /data/site.db-wal /data/site.db-shm && cp /data/backups/NAME /data/site.db"
docker compose start
```

To move to another computer: install Node.js there, copy the folder of the site without `node_modules`, and restore the newest
backup.
