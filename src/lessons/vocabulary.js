// @ts-check
/**
 * The words by which `topics.js` recognises what a text is about. Data only: a change here needs a request in
 * test/unit/lessons/requests.test.js that shows what it is good for, and one that shows whom it does not hurt.
 */

/**
 * Words and phrases that give a topic away wherever they stand. A plural is found too, and a space also stands for a
 * hyphen. Words that mean something else in everyday language are in `AMBIGUOUS`.
 * @type {Record<string, string[]>}
 */
export const KEYWORDS = {
  'customer-data': [
    'customer', 'client data', 'booking', 'reservation', 'appointment', 'crm', 'contact detail', 'personal data',
    'user profile', 'guest list', 'invoice', 'payment', 'shop', 'store front', 'checkout', 'guest', 'member', 'tenant',
    'parent', 'employee', 'patient', 'student', 'pupil', 'resident', 'applicant', 'attendee', 'participant', 'donor',
    'donation', 'volunteer', 'subscriber', 'newsletter', 'mailing list', 'their name', 'full name', 'home address', 'date of birth',
    'phone number', 'mobile number', 'guestbook',
  ],
  orders: [
    'shop', 'store front', 'checkout', 'shopping cart', 'order status', 'tracking code', 'tracking number', 'parcel',
    'shipping', 'shipment',
  ],
  forms: [
    'form', 'contact us', 'questionnaire', 'survey', 'booking', 'checkout', 'input field', 'sign up', 'signs up',
    'signed up', 'subscribe', 'opt in', 'guestbook', 'petition', 'donate', 'donation page',
  ],
  chat: ['chat', 'chatbot', 'chat bot', 'live chat', 'support widget', 'support inbox', 'support bot'],
  notifications: [
    'notification', 'notify', 'notifies', 'alert', 'reminder', 'remind', 'push message', 'warning', 'warn',
    'status update', 'order update', 'delivery update', 'updates about', 'updates via',
  ],
  messaging: [
    'sms', 'text message', 'messaging', 'messenger', 'telegram', 'whatsapp', 'send message', 'send a message',
    'direct message', 'slack', 'discord', 'microsoft teams', 'subscribe', 'subscriber', 'unsubscribe', 'opt in',
    'opt out', 'newsletter', 'chatbot', 'chat bot', 'support bot',
  ],
  whatsapp: ['whatsapp', 'whats app'],
  email: ['email', 'smtp', 'newsletter', 'mailbox', 'mailing list'],
  'phone-numbers': ['phone number', 'telephone number', 'mobile number', 'sms', 'whatsapp', 'caller'],
  auth: [
    'auth', 'authentication', 'authorization', 'authorisation', 'sign in', 'signs in', 'signed in', 'signing in',
    'log in', 'logs in', 'logged in', 'logging in', 'login', 'password', 'passcode', 'oauth', 'two factor', '2fa',
    'user account', 'access control', 'customer portal', 'client portal', 'member portal', 'member area',
  ],
  sessions: [
    'session cookie', 'session id', 'session token', 'login session', 'user session', 'stay signed in', 'remember me',
    'login', 'log in', 'logs in', 'sign in', 'signs in',
  ],
  'rate-limits': [
    'rate limit', 'rate limiting', 'rate limiter', 'throttle', 'throttling', 'brute force', 'spam', 'abuse', 'quota',
  ],
  privacy: [
    'privacy', 'gdpr', 'personal data', 'personal information', 'consent', 'anonymise', 'anonymize',
    'data protection', 'subscribe', 'subscriber', 'unsubscribe', 'opt in', 'opt out', 'newsletter',
  ],
  deletion: ['gdpr', 'right to be forgotten', 'data retention', 'retention period', 'delete customer'],
  // A table that is only read is no export: see `TABLE_FILES` in topics.js.
  exports: ['data download', 'data export'],
  admin: ['admin', 'administrator', 'admin panel', 'back office', 'backoffice', 'staff area', 'moderator'],
  webhooks: [
    'webhook', 'web hook', 'callback url', 'payment service', 'payment provider', 'payment gateway', 'stripe', 'paypal',
  ],
  http: [
    'http', 'https', 'rest api', 'api endpoint', 'endpoint', 'web server', 'http server', 'reverse proxy', 'cors',
    'live update', 'live view', 'live chat', 'real time', 'event stream', 'websocket', 'web socket',
  ],
  files: ['filesystem', 'file system'],
  secrets: [
    'api key', 'api token', 'access token', 'credential', 'private key', 'encryption key', 'secret key',
    'password manager',
  ],
  uploads: ['upload', 'uploading', 'uploaded', 'attachment', 'attach a file', 'file picker'],
  search: ['search', 'searching', 'searchable', 'full text', 'autocomplete'],
  ui: [
    'ui', 'user interface', 'dashboard', 'dark mode', 'responsive', 'accessibility', 'accessible', 'screen reader',
    'button', 'dialog', 'frontend', 'front end', 'css', 'stylesheet',
  ],
  testing: [
    'test runner', 'test framework', 'testing framework', 'testing tool', 'test tool', 'test generator', 'test report',
    'test suite', 'test coverage',
  ],
  verification: ['acceptance criteria', 'acceptance criterion', 'quality gate', 'code review', 'static analysis', 'linter'],
  'model-output': [
    'ai', 'llm', 'language model', 'gpt', 'ai generated', 'model output', 'ai assistant', 'chatbot', 'chat bot',
    'support bot', 'summarise', 'summarize',
  ],
  'model-routing': [
    'model routing', 'model router', 'fallback model', 'llm provider', 'model provider', 'token budget',
  ],
  scheduling: [
    'schedule', 'scheduled', 'scheduler', 'scheduling', 'cron', 'every day', 'every morning', 'every evening',
    'every night', 'every week', 'every hour', 'daily', 'hourly', 'weekly', 'nightly', 'recurring',
  ],
  capabilities: [
    'plugin system', 'plug in system', 'plugin manager', 'plug in manager', 'plugin marketplace', 'extension system',
    'tool registry', 'capability registry',
  ],
  workflows: [
    'workflow engine', 'workflow builder', 'workflow editor', 'workflow tool', 'automation platform',
    'automation tool', 'approval step', 'job queue', 'task queue', 'job scheduler', 'task scheduler', 'job runner',
    'build pipeline', 'deployment pipeline',
  ],
  'web-content': [
    'scrape', 'scraping', 'scraper', 'crawl', 'crawler', 'crawling', 'web content', 'html parser', 'rss', 'feed reader',
    'fetch page',
  ],
  dependencies: [
    'dependency', 'npm package', 'npm install', 'lockfile', 'lock file', 'package manager', 'third party package',
  ],
  deployment: ['deploy', 'deployed', 'deployment', 'docker', 'dockerfile', 'production server', 'systemd', 'kubernetes'],
  cli: ['cli', 'command line', 'command line tool', 'console tool', 'shell command'],
};

/**
 * Words with an ordinary meaning of their own: a training session, a business directory, a secret recipe. They name a
 * topic only when the same sentence holds a second sign of it.
 * @type {Record<string, { words: string[], signs: string[] }>}
 */
export const AMBIGUOUS = {
  'customer-data': {
    words: ['order', 'lead', 'client', 'email address'],
    signs: [
      'enter', 'leave', 'type', 'their', 'phone', 'form', 'sign up', 'register', 'collect', 'visitor',
      'customer', 'shop', 'online', 'buy', 'sell', 'sale', 'place', 'delivery', 'deliver', 'pay', 'product', 'menu',
      'restaurant', 'bakery', 'parcel', 'contact', 'crm', 'appointment', 'log in', 'sign in', 'portal',
    ],
  },
  orders: {
    words: ['order', 'payment', 'delivery', 'purchase'],
    signs: ['customer', 'shop', 'online', 'buy', 'sell', 'place', 'pay', 'product', 'menu', 'restaurant', 'bakery', 'parcel'],
  },
  notifications: {
    words: ['confirm', 'confirmation'],
    signs: ['email', 'sms', 'whatsapp', 'text message', 'message', 'send', 'sent'],
  },
  // Alone it is a device: "phone-friendly", "on every phone".
  'phone-numbers': {
    words: ['phone', 'telephone'],
    signs: [
      'number', 'name', 'enter', 'leave', 'type', 'call back', 'call me back', 'call them back', 'call you back', 'sms',
      'text message', 'contact',
    ],
  },
  sessions: {
    words: ['session', 'cookie'],
    signs: ['browser', 'login', 'log in', 'logs in', 'sign in', 'signs in', 'user account', 'expire', 'server', 'http', 'token'],
  },
  // What a sentence says is deleted is looked at in `SENTENCES` of topics.js.
  deletion: { words: ['delete', 'deletion', 'erase', 'erasure'], signs: ['personal data', 'privacy', 'account'] },
  exports: {
    words: ['export', 'exported', 'download', 'downloaded', 'pdf'],
    signs: [
      'csv', 'json', 'list', 'data', 'invoice', 'report', 'record', 'order', 'booking', 'answer', 'statement', 'table',
      'backup',
    ],
  },
  files: {
    words: ['file', 'folder', 'directory', 'directories'],
    signs: [
      'rename', 'renames', 'move', 'copy', 'copies', 'overwrite', 'delete', 'deletes', 'zip', 'archive', 'backup',
      'back up', 'sort', 'convert', 'organise', 'organize', 'sync', 'disk', 'edit', 'replace', 'duplicate',
    ],
  },
  secrets: {
    words: ['secret'],
    signs: ['key', 'token', 'vault', 'encrypt', 'encrypted', 'environment', 'rotate', 'config', 'configuration', 'server'],
  },
  testing: {
    words: ['test', 'testing', 'unit test', 'fixture'],
    signs: ['runs', 'runner', 'generate', 'coverage', 'source code', 'code base', 'codebase', 'repository', 'ci'],
  },
  verification: {
    words: ['verify', 'verifies', 'verification'],
    signs: ['code', 'software', 'program', 'build', 'test', 'generated'],
  },
  'model-output': {
    words: ['prompt', 'conversation'],
    signs: ['ai', 'llm', 'model', 'gpt', 'generate', 'assistant', 'chatbot'],
  },
  capabilities: {
    words: ['plugin', 'plug in', 'capability', 'extension', 'mcp server'],
    signs: ['install', 'installs', 'load', 'loads', 'manage', 'manages', 'registry', 'marketplace', 'rollback', 'roll back',
      'third party', 'enable', 'version'],
  },
  workflows: {
    words: ['workflow', 'pipeline', 'automation', 'job'],
    signs: ['engine', 'platform', 'editor', 'step', 'trigger', 'approve', 'approval', 'queue', 'pause', 'resume', 'retry',
      'retries', 'webhook'],
  },
  deployment: {
    words: ['container', 'hosting'],
    signs: ['image', 'server', 'cloud', 'web', 'website', 'domain', 'registry', 'docker'],
  },
  cli: { words: ['terminal'], signs: ['command', 'shell', 'script', 'ssh', 'console'] },
};

/** Words that say nothing about what a piece of software does, in the singular. */
export const COMMON_WORDS = new Set(
  `about above accept according across act actual add address after again against agent all allow almost already also
    always among and another answer any anything app application are around ask automatically away back bad based
    because become been before behind being below best better between big both bring build built but call can cannot
    case cause change check choose clear click client code come common complete contain content copy correct could
    create current customer data day default did different does doing done dont down during each easy either else enough
    even ever every everything exact example existing expect extra fail false far feature few field file find first fix
    follow for found four from full further general get give given goe going good great had happen hard has have having
    held help her here him his hold how however include inside instead into isnt item its itself just keep kept
    kind know large last later least leave left less let like line list little log long look lot made main make making
    many matter may mean might mode more most move much must name need never new next nice non none nor not note
    nothing now number off offer often old one only open other our out over own owner page part pas people per person
    place plain please point possible present problem project provide put question quick rather read real really
    reason receive record request require result return right rule run safe same say second see seem self separate
    server service set several shall she short should show simple since single site small software some somebody someone
    something start state still stop store such support sure system take taken tell than that the their them then there
    these they thing think this those three through time together too tool total true try turn two type under
    until upon use used useful user using value version very via visible visit want was way web website well were
    what when where whether which while who whole whose why will with within without word work working would write
    written wrong yes yet you your`
    .split(/\s+/),
);
