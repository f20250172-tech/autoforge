// @ts-check
/** The matcher on the real collection: the requests with which its editor found the weaknesses of the first version. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { LESSON_TAGS, parseLesson } from '../../../src/lessons/format.js';
import { inferTags, matchLessons } from '../../../src/lessons/match.js';
import { lessonsForSpec } from '../../../src/lessons/prompt.js';
import { findTopics } from '../../../src/lessons/topics.js';
import { sampleLesson } from './sample.js';

const DIR = path.resolve(import.meta.dirname, '../../../knowledge/lessons');
const collection = fs.readdirSync(DIR, { recursive: true }).map(String)
  .filter((file) => file.endsWith('.md') && !/README/.test(file))
  .map((file) => parseLesson(fs.readFileSync(path.join(DIR, file), 'utf8'), { file }));
const CSRF = 'csrf-check-on-every-changing-route';
const ENCODE = 'encode-for-the-place-of-output';
const BASELINE = [CSRF, ENCODE];
const NONE = collection.map((lesson) => lesson.id);
const ONLY_BASELINE = NONE.filter((id) => !BASELINE.includes(id));
const PHONE = ['typed-numbers-need-a-country-code', 'drop-the-trunk-zero'];
const PAGES = ['check-address-at-connect-time', 'web-text-is-data-even-from-store', 'hidden-page-text-reaches-models'];

/** @param {string} text @param {string} [kind] @param {typeof collection} [lessons] */
const idsFor = (text, kind = 'web', lessons = collection) =>
  matchLessons(lessons, { text, kind }).map((match) => match.lesson.id);

/**
 * `needs`: lessons that must be among those given. `not`: lessons that must not be; `NONE` when none fits at all.
 * @type {Array<{ kind: string, text: string, needs: string[], not: string[] }>}
 */
const REQUESTS = [
  {
    kind: 'web',
    text: 'A booking website for a hair salon where customers pick a time slot and get an SMS reminder the day '
      + 'before.',
    needs: [
      'typed-numbers-need-a-country-code', 'messages-go-to-addresses-of-the-request',
      'consent-belongs-to-an-address', ...BASELINE,
    ],
    not: [
      'plan-for-the-messaging-window-and-price', 'deletion-covers-former-details', 'tracking-code-proves-one-order',
    ],
  },
  {
    kind: 'cli',
    text: 'A command-line tool that renames photos in a folder by the date they were taken, with a dry-run '
      + 'option and undo.',
    needs: ['safe-point-before-every-change'],
    not: [
      ...BASELINE, 'archives-leave-secrets-behind', 'private-files-get-private-modes',
      'checked-code-must-not-decide-its-result',
    ],
  },
  {
    kind: 'web',
    text: 'A customer portal where clients log in with a password and download their invoices as PDF files.',
    needs: [
      'login-limits-need-both-sides', 'recheck-password-before-session', 'exports-without-session-values',
      ...BASELINE,
    ],
    not: ['opt-out-understands-plain-words', 'safe-point-before-every-change'],
  },
  {
    kind: 'web',
    text: 'A newsletter sign-up page that confirms each e-mail address and lets people unsubscribe.',
    needs: [
      'consent-belongs-to-an-address', 'opt-out-understands-plain-words', 'an-opt-out-outlives-other-events',
      ...BASELINE,
    ],
    not: ['login-limits-need-both-sides', 'verified-allows-no-open-problem'],
  },
  {
    kind: 'web',
    text: 'An inventory tracker for one user: add items, change the stock, search the list and get a warning '
      + 'when stock is low.',
    needs: [...BASELINE, 'alert-limits-bundle-never-drop'],
    not: ['web-text-is-data-even-from-store', 'contact-details-are-claims'],
  },
  {
    kind: 'web',
    text: 'A webhook receiver that accepts events from a payment service and forwards them to an e-mail '
      + 'address.',
    needs: ['webhooks-need-a-proven-sender', ...BASELINE],
    not: ['deletion-must-not-blank-ordinary-words', 'consent-belongs-to-an-address'],
  },
  {
    kind: 'capability',
    text: 'A tool that an AI agent can call to convert units such as miles to kilometres.',
    needs: [],
    not: NONE,
  },
  {
    kind: 'workflow',
    text: 'A workflow that collects sales numbers every morning and posts a daily report to a chat channel.',
    needs: ['build-messages-to-the-channel-length', 'stored-is-not-delivered'],
    not: ['automatic-replies-need-a-ceiling', 'hours-gate-every-step', 'self-starting-things-start-off'],
  },
  {
    kind: 'web',
    text: 'A small shop where customers order cakes and get WhatsApp updates about their order.',
    needs: [
      'tracking-code-proves-one-order', 'plan-for-the-messaging-window-and-price',
      'typed-numbers-need-a-country-code', ...BASELINE,
    ],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'A survey website with a public questionnaire and a CSV export of the answers for the owner.',
    needs: ['exports-without-session-values', ...BASELINE],
    not: ['typed-numbers-need-a-country-code'],
  },
  // Words that select a topic only with a second sign
  {
    kind: 'web',
    text: 'A website with my cookie recipes',
    needs: [],
    not: ['cookies-reach-every-port', 'login-limits-need-both-sides', 'exports-without-session-values'],
  },
  {
    kind: 'web',
    text: 'A page that shows the training sessions of our football team',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A business directory for our town',
    needs: [],
    not: ['archives-leave-secrets-behind', 'safe-point-before-every-change', 'private-files-get-private-modes'],
  },
  {
    kind: 'web',
    text: 'A plan of my container garden',
    needs: [],
    not: ['archives-leave-secrets-behind', 'rollback-returns-to-what-was-active'],
  },
  {
    kind: 'web',
    text: 'A page with the departure times at the bus terminal',
    needs: [],
    not: ['checked-code-must-not-decide-its-result'],
  },
  {
    kind: 'web',
    text: 'A page about our sales pipeline',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page with facts about pregnancy tests',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A daily writing prompt for my class',
    needs: [],
    not: ['cut-off-output-is-not-complete', 'hours-gate-every-step', 'self-starting-things-start-off'],
  },
  {
    kind: 'web',
    text: 'A tic-tac-toe game that keeps the score in the current session',
    needs: [],
    not: ['cookies-reach-every-port', 'recheck-password-before-session'],
  },
  // Pages that people type into
  {
    kind: 'web',
    text: 'Guests type their name and mobile number and we tell them when their table is free',
    needs: [...BASELINE, 'typed-numbers-need-a-country-code', 'messages-go-to-addresses-of-the-request'],
    not: ['login-limits-need-both-sides', 'digits-are-not-always-a-phone-number'],
  },
  {
    kind: 'web',
    text: 'A page where tenants report repairs and the landlord answers them',
    needs: [...BASELINE],
    not: ['deletion-covers-former-details'],
  },
  {
    kind: 'web',
    text: 'A lost and found page where people post pictures of things they found',
    needs: [...BASELINE],
    not: ['stored-is-not-delivered'],
  },
  {
    kind: 'web',
    text: 'A page where neighbours offer and ask for help',
    needs: [...BASELINE],
    not: ['a-waiting-question-blocks-only-itself'],
  },
  {
    kind: 'web',
    text: 'A quiz where players enter their name for a high score table',
    needs: [...BASELINE],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'A page where visitors leave their name and a greeting',
    needs: [...BASELINE],
    not: ['an-opt-out-outlives-other-events'],
  },
  {
    kind: 'web',
    text: 'A petition page that people sign',
    needs: [...BASELINE],
    not: ['recheck-password-before-session'],
  },
  {
    kind: 'web',
    text: 'A URL shortener: paste a long address, get a short one',
    needs: [...BASELINE],
    not: ['consent-belongs-to-an-address'],
  },
  {
    kind: 'web',
    text: 'A poll for our club',
    needs: [...BASELINE],
    not: ['separate-records-need-a-merge'],
  },
  {
    kind: 'web',
    text: 'A calculator where I type in a price and get the tax',
    needs: [...BASELINE],
    not: ['contact-details-are-claims'],
  },
  {
    kind: 'web',
    text: 'A page where parents send in their children\'s allergies',
    needs: [...BASELINE],
    not: ['stored-is-not-delivered'],
  },
  {
    kind: 'web',
    text: 'A secret santa page where everybody writes down a wish',
    needs: [...BASELINE],
    not: ['scan-for-secrets-before-shipping', 'custom-header-values-are-keys', 'servers-echo-secrets'],
  },
  {
    kind: 'web',
    text: 'A job board where companies post jobs and people apply',
    needs: [...BASELINE],
    not: ['a-waiting-question-blocks-only-itself', 'hours-gate-every-step'],
  },
  // Builds with a scripted or real model
  {
    kind: 'web',
    text: 'A booking website for my hair salon where customers pick a service and a time',
    needs: [...BASELINE, 'contact-details-are-claims', 'limit-records-from-anonymous-input'],
    not: ['build-messages-to-the-channel-length', 'deletion-must-not-blank-ordinary-words'],
  },
  {
    kind: 'cli',
    text: 'A command-line tool that renames files in a folder by a pattern',
    needs: ['safe-point-before-every-change'],
    not: [
      'archives-leave-secrets-behind', 'checked-code-must-not-decide-its-result', 'private-files-get-private-modes',
      'deletion-says-what-really-happened',
    ],
  },
  {
    kind: 'capability',
    text: 'A capability that converts units: length, weight and temperature',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A newsletter sign-up page for my bakery',
    needs: [...BASELINE, 'consent-belongs-to-an-address', 'an-opt-out-outlives-other-events'],
    not: ['login-limits-need-both-sides', 'tracking-code-proves-one-order'],
  },
  {
    kind: 'web',
    text: 'A tic-tac-toe game for two players in the browser',
    needs: [],
    not: ['limit-live-connections-per-address', 'contact-details-are-claims'],
  },
  {
    kind: 'web',
    text: 'A sign-up page for a pottery workshop. Visitors enter their name, an e-mail address or a phone '
      + 'number, and choose one of three workshop dates. Each date has at most 8 places; a full date cannot '
      + 'be chosen. The owner signs in and sees who signed up for which date, can remove a sign-up, and can '
      + 'download the list as a CSV file.',
    needs: [
      ...BASELINE, 'limit-records-from-anonymous-input', 'login-limits-need-both-sides',
      'exports-without-session-values', 'typed-numbers-need-a-country-code',
    ],
    not: [
      'deletion-covers-former-details', 'deletion-must-not-blank-ordinary-words',
      'privacy-requests-cover-duplicates', 'deletion-says-what-really-happened', 'safe-point-before-every-change',
    ],
  },
  // The other side: requests that these lessons are for
  {
    kind: 'web',
    text: 'A one-page static website for my flower shop with opening hours and photos, no forms',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A static page that shows the opening hours, the address and the telephone number of our shop',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A website for my bakery. It must work on a phone and be fast.',
    needs: [...BASELINE],
    not: ['typed-numbers-need-a-country-code'],
  },
  {
    kind: 'cli',
    text: 'A command-line tool that adds up invoice totals from a CSV file',
    needs: [],
    not: NONE,
  },
  {
    kind: 'capability',
    text: 'A test runner that runs the tests of a project and reports which failed',
    needs: ['exit-code-zero-proves-nothing', 'checked-code-must-not-decide-its-result'],
    not: ['cut-off-output-is-not-complete'],
  },
  {
    kind: 'web',
    text: 'A plug-in system: people install plug-ins from a marketplace and roll back a version',
    needs: ['same-name-is-not-same-origin', 'rollback-returns-to-what-was-active', 'foreign-patterns-can-freeze'],
    not: ['consent-belongs-to-an-address'],
  },
  {
    kind: 'workflow',
    text: 'A workflow engine with approval steps that pauses jobs outside working hours',
    needs: ['hours-gate-every-step', 'a-waiting-question-blocks-only-itself', 'self-starting-things-start-off'],
    not: ['stored-is-not-delivered'],
  },
  {
    kind: 'any',
    text: 'A router that picks a language model provider and falls back when the quota is used up',
    needs: ['oversize-prompt-goes-to-the-next-model', 'plan-for-the-daily-allowance', 'listed-models-may-be-gone'],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'workflow',
    text: 'A crawler that reads web pages every night and lets a language model summarise them',
    needs: ['web-text-is-data-even-from-store', 'hidden-page-text-reaches-models'],
    not: [...BASELINE],
  },
  {
    kind: 'web',
    text: 'A members area: members sign in, change their password and can delete their account and all their '
      + 'data',
    needs: ['login-limits-need-both-sides', 'recheck-password-before-session', 'deletion-covers-former-details'],
    not: ['archives-leave-secrets-behind'],
  },
  {
    kind: 'web',
    text: 'A CRM where staff look up customers, merge double records and delete personal data on request',
    needs: ['separate-records-need-a-merge', 'deletion-must-not-blank-ordinary-words', ...BASELINE],
    not: ['hours-gate-every-step'],
  },
  {
    kind: 'web',
    text: 'A chat bot on WhatsApp that answers questions of guests',
    needs: ['automatic-replies-need-a-ceiling', 'a-stopped-assistant-hands-over'],
    not: ['live-view-needs-a-polling-fallback'],
  },
  {
    kind: 'web',
    text: 'A website with a live chat for our visitors',
    needs: ['live-view-needs-a-polling-fallback', ...BASELINE],
    not: ['a-stopped-assistant-hands-over', 'automatic-replies-need-a-ceiling'],
  },
  {
    kind: 'cli',
    text: 'A backup tool that copies a folder into a zip archive and deletes old files',
    needs: ['deletion-says-what-really-happened', 'safe-point-before-every-change'],
    not: ['deletion-covers-former-details'],
  },
  {
    kind: 'cli',
    text: 'A client for a weather service that needs an API key',
    needs: ['servers-echo-secrets', 'private-files-get-private-modes'],
    not: ['login-limits-need-both-sides'],
  },
  // Written down with what they should get before the matcher was asked
  {
    kind: 'web',
    text: 'A website for our dog kennel: owners reserve a stay for their dog, upload the vaccination '
      + 'certificate, and we approve or decline each request',
    needs: [...BASELINE, 'contact-details-are-claims', 'limit-records-from-anonymous-input'],
    not: ['login-limits-need-both-sides', 'a-waiting-question-blocks-only-itself'],
  },
  {
    kind: 'web',
    text: 'A donation page for our animal shelter that takes payments through Stripe and sends a receipt by '
      + 'e-mail',
    needs: [
      ...BASELINE,
      'webhooks-need-a-proven-sender',
      'messages-go-to-addresses-of-the-request',
      'stored-is-not-delivered',
    ],
    not: ['login-limits-need-both-sides', 'opt-out-understands-plain-words'],
  },
  {
    kind: 'web',
    text: 'An intranet page where employees request holidays, the manager approves them, and both get an e-mail',
    needs: [...BASELINE, 'messages-go-to-addresses-of-the-request', 'stored-is-not-delivered'],
    not: ['opt-out-understands-plain-words', 'an-opt-out-outlives-other-events', 'hours-gate-every-step'],
  },
  {
    kind: 'web',
    text: 'A photo gallery of my paintings with a short text beside each picture',
    needs: [],
    not: ['safe-point-before-every-change', 'no-stranger-text-in-business-messages'],
  },
  {
    kind: 'cli',
    text: 'A command-line program that finds duplicate files on a disk and deletes them after asking',
    needs: ['deletion-says-what-really-happened', 'safe-point-before-every-change'],
    not: ['deletion-covers-former-details', 'privacy-requests-cover-duplicates', 'archives-leave-secrets-behind'],
  },
  {
    kind: 'web',
    text: 'A Telegram bot that reminds my family to take out the bins every Tuesday evening',
    needs: ['stored-is-not-delivered', 'build-messages-to-the-channel-length'],
    not: ['consent-belongs-to-an-address', 'plan-for-the-messaging-window-and-price'],
  },
  {
    kind: 'workflow',
    text: 'Every night, fetch the prices from three competitor websites, compare them with ours and e-mail me '
      + 'the differences',
    needs: ['stored-is-not-delivered'],
    not: [...BASELINE, 'consent-belongs-to-an-address', 'hours-gate-every-step'],
  },
  {
    kind: 'capability',
    text: 'A capability that checks whether an IBAN is valid',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A doctor\'s practice website where patients can ask for a repeat prescription and see an answer after '
      + 'logging in',
    needs: [...BASELINE, 'login-limits-need-both-sides', 'recheck-password-before-session'],
    not: ['deletion-covers-former-details', 'a-stopped-assistant-hands-over'],
  },
  {
    kind: 'web',
    text: 'A dashboard that shows live temperatures from our greenhouse sensors, which send their readings by '
      + 'HTTP',
    needs: ['webhooks-need-a-proven-sender', ENCODE],
    not: ['contact-details-are-claims', 'login-limits-need-both-sides'],
  },
  // A second set, written after the first one had led to changes
  {
    kind: 'web',
    text: 'A website where volunteers sign up for shifts at the food bank and get a text message the evening '
      + 'before',
    needs: [
      ...BASELINE,
      'messages-go-to-addresses-of-the-request',
      'stored-is-not-delivered',
      'consent-belongs-to-an-address',
    ],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'A page about our nature reserve with a map and the opening times',
    needs: [],
    not: ['contact-details-are-claims', 'names-belong-to-the-request', 'limit-records-from-anonymous-input'],
  },
  {
    kind: 'web',
    text: 'A cook book with forty recipes and photos',
    needs: [],
    not: ['contact-details-are-claims', 'names-belong-to-the-request', 'limit-records-from-anonymous-input'],
  },
  {
    kind: 'web',
    text: 'A photo contest where visitors upload pictures and vote once each',
    needs: [...BASELINE],
    not: ['safe-point-before-every-change'],
  },
  {
    kind: 'workflow',
    text: 'When a new order arrives by webhook, create an invoice PDF, e-mail it to the customer and post a '
      + 'note to Slack',
    needs: [
      'webhooks-need-a-proven-sender',
      'stored-is-not-delivered',
      'messages-go-to-addresses-of-the-request',
    ],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'A price comparison site that shows the cheapest offers, collected every hour from a dozen online '
      + 'shop websites',
    needs: [ENCODE],
    not: ['tracking-code-proves-one-order', 'login-limits-need-both-sides'],
  },
  {
    kind: 'cli',
    text: 'A command-line tool that checks a website for broken links',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A support chat for our web shop answered by an AI assistant, which hands over to my colleagues when '
      + 'it is stuck',
    needs: [
      ...BASELINE,
      'a-stopped-assistant-hands-over',
      'automatic-replies-need-a-ceiling',
      'contact-details-are-claims',
    ],
    not: ['tracking-code-proves-one-order'],
  },
  // Fourth review: a page that "shows" something may take input as well
  {
    kind: 'web',
    text: 'A website for our guesthouse that shows the rooms and prices and takes reservations with name, '
      + 'phone number and dates',
    needs: [...BASELINE, ...PHONE],
    not: ['login-limits-need-both-sides', 'tracking-code-proves-one-order'],
  },
  {
    kind: 'web',
    text: 'A website that shows our hotel rooms and takes reservations',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows our dance classes; parents enrol their children',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows the wedding programme and collects RSVPs from guests',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows our courses and takes enrolments',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A site that shows our cars and collects enquiries',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows open jobs and accepts applications',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A website that shows appointment slots and takes appointments from patients',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page about our charity that takes donations',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows the stock and an editor for the owner',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows a map and visitors pin places on it',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows a photo and players guess the city',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  {
    kind: 'web',
    text: 'A page that shows a countdown and visitors join the waiting list',
    needs: [...BASELINE],
    not: ONLY_BASELINE,
  },
  // The request says itself that nothing is typed; then only what is known about people speaks against it
  {
    kind: 'web',
    text: 'A static landing page for our choir, nothing is entered',
    needs: [],
    not: NONE,
  },
  {
    kind: 'web',
    text: 'A static website of our shop where customers order cakes',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A read-only dashboard for staff who log in',
    needs: [...BASELINE, 'login-limits-need-both-sides'],
    not: PHONE,
  },
  // A phone is a device, or a number that is typed
  {
    kind: 'web',
    text: 'A recipe site that looks good on every phone and on a laptop',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A quiz game people play with their mobile phones',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A phone-friendly page with a contact form',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A site about the history of the telephone',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A live scoreboard for a table football tournament which the referee updates from his phone',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'Used phones shop: people browse the phones and send us a question',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'A phone repair shop: opening hours, prices and a contact form',
    needs: [...BASELINE],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'An online shop for ceramics with a contact form. The owner signs in with a password to add '
      + 'products. Most visitors use a phone.',
    needs: [...BASELINE, 'login-limits-need-both-sides', 'forms-must-not-reveal-known-customers'],
    not: PHONE,
  },
  {
    kind: 'web',
    text: 'Guests leave their name and phone on a waiting list',
    needs: [...BASELINE, ...PHONE],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'A contact form with name, e-mail and phone',
    needs: [...BASELINE, ...PHONE],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'Leave your telephone and we call you back',
    needs: [...BASELINE, ...PHONE],
    not: ['login-limits-need-both-sides'],
  },
  {
    kind: 'web',
    text: 'Restaurant takeaway orders: customers choose dishes, leave a phone number and get an SMS when the '
      + 'food is ready',
    needs: [...BASELINE, 'typed-numbers-need-a-country-code', 'stored-is-not-delivered'],
    not: ['login-limits-need-both-sides'],
  },
  // Software that reads the pages of others
  {
    kind: 'capability',
    text: 'Read a web page and summarise it with AI',
    needs: PAGES,
    not: BASELINE,
  },
  {
    kind: 'capability',
    text: 'Fetch a URL and return the readable text of the page for an AI agent',
    needs: PAGES,
    not: BASELINE,
  },
  {
    kind: 'capability',
    text: 'Download an article from a URL and summarise it',
    needs: PAGES,
    not: BASELINE,
  },
  {
    kind: 'workflow',
    text: 'Every morning read the news websites and let AI write a summary for me',
    needs: PAGES.slice(1),
    not: [...BASELINE, 'hours-gate-every-step'],
  },
  {
    kind: 'workflow',
    text: 'Every Monday, collect the headlines of five news sites, summarise them with AI and e-mail me the result',
    needs: PAGES.slice(1),
    not: [...BASELINE, 'hours-gate-every-step'],
  },
  {
    kind: 'capability',
    text: 'Fetch a web page and return its main text',
    needs: ['check-address-at-connect-time'],
    not: NONE.filter((id) => id !== 'check-address-at-connect-time'),
  },
  {
    kind: 'cli',
    text: 'Print the main text of any article URL',
    needs: ['check-address-at-connect-time'],
    not: NONE.filter((id) => id !== 'check-address-at-connect-time'),
  },
  {
    kind: 'web',
    text: 'A read-it-later app: I paste a link and the server saves the article text',
    needs: [...BASELINE, 'check-address-at-connect-time'],
    not: ['web-text-is-data-even-from-store', ...PHONE],
  },
  {
    kind: 'web',
    text: 'A page where people paste a link and the server shows a preview with title and picture',
    needs: [...BASELINE, 'check-address-at-connect-time'],
    not: ['web-text-is-data-even-from-store', ...PHONE],
  },
  {
    kind: 'web',
    text: 'A blog where people read articles and leave comments',
    needs: [...BASELINE],
    not: PAGES,
  },
  {
    kind: 'web',
    text: 'A bookmark list: I save links with tags',
    needs: [...BASELINE],
    not: PAGES,
  },
  {
    kind: 'web',
    text: 'Visitors open the website and download our brochure',
    needs: [...BASELINE],
    not: PAGES,
  },
  {
    kind: 'web',
    text: 'A QR code page: enter a link and get a QR code',
    needs: [...BASELINE],
    not: PAGES,
  },
  // Messages are also sent by tools
  {
    kind: 'capability',
    text: 'Send a WhatsApp message to a customer',
    needs: [
      'consent-belongs-to-an-address', 'an-opt-out-outlives-other-events', 'messages-go-to-addresses-of-the-request',
      'plan-for-the-messaging-window-and-price', 'typed-numbers-need-a-country-code',
    ],
    not: BASELINE,
  },
  {
    kind: 'cli',
    text: 'A command-line tool that sends our newsletter to every customer in a list by e-mail',
    needs: [
      'consent-belongs-to-an-address', 'an-opt-out-outlives-other-events', 'messages-go-to-addresses-of-the-request',
    ],
    not: [...BASELINE, ...PHONE],
  },
  {
    kind: 'cli',
    text: 'Text my customers when their car is ready, using Twilio',
    needs: [],
    not: BASELINE,
  },
  // A table that is read is no export; a number of places is no limit on alerts
  {
    kind: 'cli',
    text: 'A tool that reads a bank statement in CSV and prints the spending per category',
    needs: [],
    not: NONE,
  },
  {
    kind: 'cli',
    text: 'Turn a CSV file into a Markdown table',
    needs: [],
    not: NONE,
  },
  {
    kind: 'cli',
    text: 'Compare two CSV files and show the differences',
    needs: [],
    not: NONE,
  },
  {
    kind: 'cli',
    text: 'Merge several spreadsheets into one',
    needs: [],
    not: NONE,
  },
  {
    kind: 'cli',
    text: 'Print the ten largest values of a column in an Excel sheet',
    needs: [],
    not: NONE,
  },
  {
    kind: 'cli',
    text: 'A tool that exports our members as a CSV file',
    needs: ['exports-without-session-values'],
    not: BASELINE,
  },
  {
    kind: 'web',
    text: 'The owner signs in and gets the participants as a spreadsheet',
    needs: [...BASELINE, 'exports-without-session-values'],
    not: PAGES,
  },
  {
    kind: 'web',
    text: 'A course sign-up with at most 12 participants and an e-mail confirmation',
    needs: [...BASELINE],
    not: ['alert-limits-bundle-never-drop', 'pauses-survive-clock-changes'],
  },
  {
    kind: 'web',
    text: 'A course sign-up with at most 12 participants',
    needs: [...BASELINE, 'limit-records-from-anonymous-input'],
    not: ['alert-limits-bundle-never-drop', 'pauses-survive-clock-changes'],
  },
];

for (const { kind, text, needs, not } of REQUESTS) {
  test(`the right lessons for: ${kind}: ${text}`, () => {
    const ids = idsFor(text, kind);
    assert.deepEqual([...needs, ...not].filter((id) => !collection.some((lesson) => lesson.id === id)), [], 'they exist');
    assert.deepEqual(needs.filter((id) => !ids.includes(id)), [], `missing in ${ids.join(', ')}`);
    assert.deepEqual(not.filter((id) => ids.includes(id)), [], `too much in ${ids.join(', ')}`);
    assert.ok(ids.length <= 8);
  });
}

test('the number of lessons is a ceiling, not a target', () => {
  const counts = REQUESTS.map(({ kind, text }) => idsFor(text, kind).length);
  assert.ok(REQUESTS.length >= 30);
  assert.ok(counts.filter((count) => count <= 2).length >= 15, counts.join());
  assert.ok(counts.filter((count) => count === 8).length < counts.length / 3, counts.join());
});

test('a lesson about webhooks stands first for a webhook receiver', () => {
  assert.equal(idsFor(REQUESTS[5].text)[0], 'webhooks-need-a-proven-sender');
});

test('the kind of software names no topic: a capability is not software about plug-ins', () => {
  const lessons = ['cli', 'capabilities', 'workflows', 'chat'].map((tag) => sampleLesson({ id: tag, applies: [tag], kinds: ['any'] }));
  for (const kind of ['cli', 'capability', 'workflow', 'web']) assert.deepEqual(idsFor('Converts miles', kind, lessons), [], kind);
  assert.deepEqual(idsFor('A command-line tool that converts miles', 'cli', lessons), ['cli']);
  assert.deepEqual(idsFor('A plug-in manager', 'web', lessons), ['capabilities']);
});

test('every website gets the two basic lessons, except one whose request says that nothing is typed', () => {
  const baseline = [...BASELINE].sort();
  for (const text of ['Keep a list of my plants: add one, edit it', 'Something nice for my club', 'A page with a map where neighbours meet',
    'A page that shows the phases of the moon', 'A page that shows the menu and lets people reserve a table', 'A static site with a contact form', 'No accounts, but people can comment']) {
    assert.deepEqual(idsFor(text).filter((id) => baseline.includes(id)).sort(), baseline, text);
  }
  for (const text of ['A static website about my village', 'A read-only page with our prices', 'A website that is static',
    'A page about our bakery, without forms or a login', 'A page about my cat, nothing is entered']) {
    assert.deepEqual(idsFor(text), [], text);
  }
  assert.deepEqual(idsFor('Keep a list of my plants: add one, edit it', 'cli').filter((id) => baseline.includes(id)), []);
  const [match] = matchLessons(collection, { text: 'Add plants to a list', kind: 'web' });
  assert.match(match.why.join('\n'), /every website where people do more than look/);
  // Chosen by its tags: a lesson that is not in the collection yet belongs to it as well.
  const later = sampleLesson({ id: 'later', applies: ['forms', 'http'] });
  assert.deepEqual(idsFor('Add plants to a list', 'web', [later, sampleLesson()]), ['later']);
});

test('before the kind of software is decided, a request for a page gets the basic lessons, a tool does not', () => {
  const ids = (/** @type {string} */ text) => matchLessons(collection, { text }).map((match) => match.lesson.id);
  assert.deepEqual(ids('A page where visitors leave a greeting').sort(), [...BASELINE].sort());
  assert.deepEqual(ids('A tool that converts miles'), []);
  assert.ok(!ids('A crawler that reads web pages every night').includes(CSRF));
  // It reads the pages of others and is a website itself.
  assert.ok(ids('A website where people paste a link and the server shows a preview').includes(CSRF));
});

test('the baseline keeps its place however many other lessons fit better, but not the whole of a short list', () => {
  const text = 'A shop with customers, orders, a contact form, WhatsApp, SMS and e-mail notifications, consent and a chat';
  for (const id of BASELINE) assert.ok(idsFor(text).includes(id), id);
  const two = matchLessons(collection, { text, kind: 'web', limit: 2 }).map((match) => match.lesson.id);
  assert.equal(two.length, 2);
  assert.ok(!BASELINE.includes(two[0]));
  assert.equal(matchLessons(collection, { text, kind: 'web', limit: 1 }).length, 1);
});

test('the two basic lessons are read, not only chosen: a prompt of the size that builds use holds both', () => {
  for (const { kind, text } of REQUESTS) {
    const matches = matchLessons(collection, { text, kind });
    const spec = lessonsForSpec(matches, { maxChars: 5000 });
    for (const id of BASELINE.filter((basic) => matches.some((match) => match.lesson.id === basic))) {
      assert.ok(spec.includes(`[${id}]`), `${id} is cut from the prompt for: ${text}`);
    }
  }
});

test('at most two lessons stand before the basic ones: the best of each clear topic, one word for one place', () => {
  const first = (/** @type {string} */ text) => idsFor(text).slice(0, 2);
  // Many lessons fit any shop with e-mails and share more topics; the one about webhooks is the one it cannot do without.
  const donation = 'A donation page that takes payments through Stripe and sends a receipt by e-mail';
  assert.ok(first(donation).includes('webhooks-need-a-proven-sender'), first(donation).join());
  assert.equal(idsFor(donation).slice(2, 4).filter((id) => BASELINE.includes(id)).length, 2);
  // "WhatsApp" is one word: phone numbers and the price of messages do not push out what a chat bot is about.
  assert.deepEqual(first('A chat bot on WhatsApp that answers questions of guests').sort(),
    ['a-stopped-assistant-hands-over', 'automatic-replies-need-a-ceiling']);
  // Without a better one, nothing is put in front of them.
  assert.deepEqual(first('A poll for our club').sort(), [...BASELINE].sort());
});

test('an unrelated request gets at most the baseline', () => {
  const others = idsFor('A tic-tac-toe game for two players').filter((id) => !BASELINE.includes(id));
  assert.deepEqual(others, []);
});

test('topics are found in the words people use', () => {
  /** @type {Array<[string, string[]]>} */
  const cases = [
    ['A newsletter sign-up page', ['customer-data', 'forms', 'messaging', 'email', 'privacy']],
    ['People sign up for the pottery workshop', ['customer-data', 'forms']],
    ['Users sign up and keep their own lists', ['customer-data', 'forms', 'auth']],
    ['Members sign up for an account', ['customer-data', 'forms', 'auth']],
    ['Let readers subscribe and unsubscribe', ['forms', 'messaging', 'privacy']],
    ['with a double opt-in', ['forms', 'messaging', 'privacy']],
    ['Show a warning when it rains', ['notifications']],
    ['Readers receive weekly updates', ['notifications', 'scheduling']],
    ['The tool updates the list', []],
    ['Download the report as a PDF', ['exports']],
    ['Download the list as CSV', ['exports']],
    ['Reads the numbers from a CSV file', []],
    ['A chart of a CSV', []],
    ['Save the table as an Excel file', ['exports']],
    ['Merge two spreadsheets of customers', ['customer-data', 'exports']],
    ['Send every customer in a CSV file a letter', ['customer-data']],
    ['Download our app', []],
    ['A client portal', ['customer-data', 'auth']],
    ['A function an AI agent can call', []],
    ['An AI agent that answers', ['model-output']],
    ['The owner signs in with a password', ['auth', 'sessions', 'admin']],
    ['The owner can remove a sign-up for the workshop', ['forms', 'admin']],
    ['Accounts are deleted after a year', ['deletion']],
    ['Customers can delete all their data', ['customer-data', 'deletion']],
    ['At most 8 places for each date', ['rate-limits']],
    ['A name of at most 40 characters', []],
    ['It works on a phone', []],
    ['Call us by phone', []],
    ['It is phone-friendly', []],
    ['It fits small phone screens', []],
    ['People enter a greeting on their phones', []],
    ['A contact form that works on every phone', ['forms']],
    ['Enter your phone', ['phone-numbers']],
    ['An e-mail or a phone', ['email', 'phone-numbers']],
    ['No login and no newsletter', []],
    ['Without a form, a login or a chat', []],
    ['Post the numbers to a channel', ['notifications', 'messaging']],
    ['Send a line to Slack or Discord', ['messaging']],
    ['Remind me about unpaid invoices and payments', ['customer-data', 'notifications']],
    ...['guests', 'members', 'tenants', 'parents', 'employees', 'patients', 'students'].map((who) =>
      /** @type {[string, string[]]} */ ([`A list for ${who}`, ['customer-data']])),
    // The software writes to somebody, or somebody only types an address
    ['Both get an e-mail', ['notifications', 'email']],
    ['It e-mails me the differences', ['notifications', 'email']],
    ['Volunteers get a text message', ['customer-data', 'notifications', 'messaging']],
    ['Enter an e-mail address', ['customer-data']],
    ['We send it to an e-mail address', ['email']],
    // Somebody takes a place, or the word means something else
    ['Owners reserve a stay', ['customer-data', 'forms']],
    ['To book a table', ['forms']],
    ['Our nature reserve', []],
    ['A cook book', []],
    // What is deleted stands before the word
    ['Finds old files and deletes them', ['deletion', 'files']],
    ['Finds old jokes and deletes them', []],
    // Pages of others, or the own ones
    ['Collected from three competitor websites', ['web-content']],
    ['Monitors web pages for changes', ['web-content']],
    ['Shows weather taken from other websites', ['web-content']],
    ['Checks a list of links', ['web-content']],
    ['Get a web page for my bakery', []],
    ['Members share links with each other', ['customer-data']],
    // Somebody supplies the address, so the software makes requests for strangers
    ['Enter a web address and the page is summarised', ['http', 'web-content']],
    ['Open a URL and return the title', ['http', 'web-content']],
    ['Paste a long URL, get a short one', []],
    ['Download our brochure from the website', []],
    // Devices that report by themselves, or people who report about devices
    ['Sensors send their readings to it', ['webhooks']],
    ['People see the vending machines and report faults', []],
    ['A page with a search box', ['search']],
    ['Search the web for recipes', ['web-content']],
    ['Search my notes and search the web', ['search', 'web-content']],
    ['Search engine optimisation', []],
  ];
  for (const [text, tags] of cases) assert.deepEqual(inferTags(text), tags, text);
});

test('one word that names two topics is one sign; a lesson about a broad topic needs a second one', () => {
  const ids = (/** @type {string} */ text, /** @type {string[]} */ applies) => idsFor(text, 'web', [sampleLesson({ applies, title: 'T', mistake: 'M', rule: ['R'] })]);
  assert.deepEqual(ids('A booking page', ['customer-data', 'forms', 'chat']), [], '"booking" names two of them');
  assert.deepEqual(ids('A booking page for customers', ['customer-data', 'forms', 'chat']), ['sample-lesson']);
  assert.deepEqual(ids('A booking page', ['customer-data', 'forms']), ['sample-lesson'], 'nothing else is asked for');
  assert.deepEqual(ids('A page for customers', ['customer-data', 'deletion']), []);
  assert.deepEqual(ids('A page for customers', ['customer-data']), ['sample-lesson'], 'its author asks for nothing more');
  assert.deepEqual(ids('A page with a password', ['auth', 'deletion']), ['sample-lesson'], 'a topic that says enough');
  assert.deepEqual(ids('Delete the account of a customer', ['deletion', 'privacy']), ['sample-lesson']);
  assert.deepEqual(ids('A page with a password', ['deletion', 'auth']), [], 'the main topic decides');
});

test('one word for a phone is one sign, however it is written', () => {
  assert.deepEqual([...findTopics('Guests leave their phone number').get('phone-numbers') ?? []], ['phonenumber']);
});

test('a request with a long run of spaces is read at once', () => {
  const start = performance.now();
  assert.deepEqual(inferTags(`Read${' '.repeat(60_000)}my notes`), []);
  assert.ok(performance.now() - start < 1000);
});

test('the lesson about foreign forms does not lock out visitors of a site that hides its referrer', () => {
  const { rule, counterCase, check } = collection.find(({ id }) => id === CSRF) ?? assert.fail();
  const text = rule.join('\n');
  assert.match(text, /accept "Sec-Fetch-Site: same-origin"\. Otherwise refuse a foreign Origin and "null"/);
  assert.match(text, /no "Referrer-Policy: no-referrer" on pages with forms.*same-origin or strict-origin-when-cross-origin/);
  assert.match(counterCase, /"null" locks out/);
  assert.match(check.join('\n'), /real browser and the site's own headers/);
});

test('"e-mail" is one word, and words that fit everything do not count', () => {
  const lesson = sampleLesson({ title: 'Email mail', applies: ['cli'], mistake: 'The owner of the service.' });
  const why = (/** @type {string} */ text) => matchLessons([lesson], { text, tags: ['cli'] })[0].why.join('\n');
  assert.match(why('E-Mails by e-mail'), /same words: email$/m);
  assert.doesNotMatch(why('customer owner service address file user data'), /same words/);
});

test('a rare topic counts more than a common one, severity more than a coincidence but less than a topic', () => {
  const common = Array.from({ length: 9 }, (_, i) => sampleLesson({ id: `common-${i}`, applies: ['chat'] }));
  const rare = sampleLesson({ id: 'rare', applies: ['webhooks'] });
  assert.equal(idsFor('A chat with webhooks', 'web', [...common, rare])[0], 'rare');

  const one = { title: 'T', mistake: 'M', rule: ['R'] };
  const severe = sampleLesson({ ...one, id: 'severe', applies: ['auth', 'files'], severity: 'high' });
  const broad = sampleLesson({ ...one, id: 'broad', applies: ['auth', 'exports'], severity: 'low' });
  const wordy = sampleLesson({ ...one, id: 'wordy', applies: ['auth', 'files'], severity: 'low', title: 'Parrots' });
  const ids = (/** @type {string} */ text) => idsFor(text, 'web', [broad, wordy, severe]);
  assert.deepEqual(ids('A login for parrots with a CSV'), ['broad', 'severe', 'wordy']);
});

test('at most three lessons of one family come first, unless nothing else fits', () => {
  const family = (/** @type {string} */ tag, /** @type {number} */ n) =>
    Array.from({ length: n }, (_, i) => sampleLesson({ id: `${tag}-${i}`, applies: [tag], kinds: ['any'] }));
  const text = 'A chat about uploads with a CSV export';
  const mixed = idsFor(text, 'workflow', [...family('chat', 9), ...family('uploads', 9), ...family('exports', 9)]);
  for (const tag of ['chat', 'uploads', 'exports']) {
    assert.ok(mixed.filter((id) => id.startsWith(tag)).length <= 3, mixed.join());
  }
  assert.equal(idsFor(text, 'workflow', family('chat', 9)).length, 8);
  for (const request of REQUESTS) {
    const matches = matchLessons(collection, request);
    const counts = Map.groupBy(matches, (match) => match.lesson.applies[0]);
    const others = matchLessons(collection, { ...request, limit: 99 }).slice(matches.length);
    for (const [tag, list] of counts) {
      assert.ok(list.length <= 3 || others.every((match) => match.lesson.applies[0] === tag), `${tag}: ${request.text}`);
    }
  }
});

test('an empty collection and 500 lessons', () => {
  assert.deepEqual(matchLessons([], { text: REQUESTS[0].text, kind: 'web' }), []);
  const many = Array.from({ length: 500 }, (_, i) => ({
    ...collection[i % collection.length], id: `lesson-${i}`, applies: [LESSON_TAGS[i % 30], LESSON_TAGS[(i * 7 + 1) % 30]],
  }));
  matchLessons(many, REQUESTS[0]); // the first call also pays for compiling
  const times = Array.from({ length: 5 }, () => {
    const start = process.cpuUsage();
    assert.ok(matchLessons(many, REQUESTS[0]).length > 0);
    const { user, system } = process.cpuUsage(start);
    return (user + system) / 1000;
  });
  // Processor time and the fastest of five, because other tests run at the same time: about 30 ms on an idle computer.
  assert.ok(Math.min(...times) < 200, `${Math.min(...times)} ms`);
});

test('the page about the collection says what the files say', () => {
  const readme = fs.readFileSync(path.join(DIR, 'README.md'), 'utf8');
  const rows = [...readme.matchAll(/^\| \[([a-z0-9-]+)\]\((\S+)\) \| (.*) \| (.*) \| (.*) \|$/gm)].map((row) => row.slice(1));
  assert.deepEqual(
    rows.map(([id, file, title, tags, severity]) => [id, path.posix.basename(file, '.md'), title, tags, severity]).sort(),
    collection.map(({ id, title, applies, severity }) => [id, id, title, applies.join(', '), severity]).sort(),
  );
  const counts = [...readme.matchAll(/^\| `([a-z-]+)` \| .* \| (\d+) \|$/gm)].map(([, tag, count]) => [tag, Number(count)]);
  assert.deepEqual(counts, LESSON_TAGS.map((tag) => [tag, collection.filter(({ applies }) => applies.includes(tag)).length]));
  assert.match(readme, new RegExp(`: ${collection.length} files in 4 folders`));
});
