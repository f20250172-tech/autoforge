/*
 * Used by start.bat and start.sh: checks the version of Node.js and creates .env on the first start.
 *
 * Old syntax on purpose: this file must run on every old Node.js, or people would see a syntax error instead of the
 * hint to update.
 */
'use strict';

var crypto = require('crypto');
var fs = require('fs');
var path = require('path');

var MIN_MAJOR = 22;
var MIN_MINOR = 16;
/** Without characters that look alike. */
var LETTERS = 'abcdefghjkmnpqrstuvwxyzACDEFGHJKLMNPQRTUVWXY34679';

/** Whether this version is new enough. No 23 has the full-text search that the site needs. @param {string} version */
function isSupported(version) {
  var parts = String(version).replace(/^v/, '').split('.');
  var major = Number(parts[0]);
  return major > 23 || (major === MIN_MAJOR && Number(parts[1]) >= MIN_MINOR);
}

/** 20 characters, more than 100 bits. */
function createPassword() {
  var text = '';
  while (text.length < 23) {
    if (text.length % 6 === 5) {
      text += '-';
      continue;
    }
    var byte = crypto.randomBytes(1)[0];
    // Values above the last full round would make some letters more likely.
    if (byte < 256 - (256 % LETTERS.length)) text += LETTERS[byte % LETTERS.length];
  }
  return text;
}

/**
 * Create .env from .env.example unless it exists.
 * Returns the new admin password; '' when nothing was created or the site has its admin account already.
 * @param {string} root
 */
function createEnvFile(root) {
  var target = path.join(root, '.env');
  if (fs.existsSync(target)) return '';
  var text = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  var isNew = !fs.existsSync(path.join(root, 'data', 'site.db'));
  var password = isNew ? createPassword() : '';
  if (password) {
    var filled = text.replace(/^ADMIN_PASSWORD=[ \t]*(\r?)$/m, 'ADMIN_PASSWORD=' + password + '$1');
    if (filled === text) throw new Error('.env.example has no empty ADMIN_PASSWORD line.');
    text = filled;
  }
  // "wx": never overwrite a file that appeared in the meantime. Readable by this account only (not on Windows).
  fs.writeFileSync(target, text, { flag: 'wx', mode: 384 });
  return password;
}

function main() {
  var root = path.join(__dirname, '..');
  if (!isSupported(process.version)) {
    console.error('This site needs Node.js ' + MIN_MAJOR + '.' + MIN_MINOR + ' or newer (not 23). Installed is '
      + process.version + '.\nDownload the "LTS" version from https://nodejs.org and run this again.');
    process.exit(1);
  }
  try {
    var password = createEnvFile(root);
    if (password) {
      console.log('\n  Welcome! Your settings are in the file .env (made just now).\n'
        + '\n  Sign in to the admin page with\n'
        + '    user name: admin\n'
        + '    password:  ' + password + '\n'
        + '\n  Write it down: it is shown only now. (Until you change it, it is also in .env.)\n');
    }
  } catch (err) {
    console.error('Could not create the file .env: ' + (err instanceof Error ? err.message : err));
    process.exit(1);
  }
}

module.exports = { isSupported: isSupported, createPassword: createPassword, createEnvFile: createEnvFile };

if (require.main === module) main();
