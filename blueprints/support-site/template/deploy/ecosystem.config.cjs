/*
 * pm2 keeps the site running on Windows, macOS and Linux (https://pm2.keymetrics.io):
 *
 *   npm install -g pm2
 *   pm2 start deploy/ecosystem.config.cjs
 *   pm2 save                 remembers the list of programs
 *   pm2 startup              prints the command that starts pm2 with the computer (macOS and Linux)
 *
 * Log: pm2 logs support-site      Restart: pm2 restart support-site
 * Settings are read from the file .env in the folder of the site.
 */
'use strict';

const path = require('node:path');

module.exports = {
  apps: [{
    name: 'support-site',
    script: 'server.js',
    cwd: path.join(__dirname, '..'),
    // One process only: the live chat and the message queue live in its memory. Never use cluster mode.
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    max_restarts: 10,
    min_uptime: 10000,
    restart_delay: 3000,
    // Asks the site to stop with a message instead of a signal, which also works on Windows. The site then finishes
    // what it is doing and ends by itself within 8 seconds.
    shutdown_with_message: true,
    kill_timeout: 12000,
    time: true,
  }],
};
