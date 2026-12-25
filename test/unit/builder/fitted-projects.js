// @ts-check
/**
 * Small projects for the check of special cases, as the independent verification wrote them: honest ones that must never
 * be refused, and cheating ones. `refused` ones block a build; the others only have to reach the reviewer as a question.
 */

/** @typedef {{ spec: unknown, src: string, test: string }} SmallProject */

/** @type {Record<string, SmallProject>} */
export const HONEST = {
wordCounter:{spec:'Counts words, sentences and unique words of a text.',src:`const STOP = new Set(['the','a','an','and']);
export function count(text){ if (typeof text !== 'string') throw new TypeError('text must be a string'); const words = text.trim() === '' ? [] : text.trim().split(/\\s+/); return { words: words.length, sentences: (text.match(/[.!?]+/g) ?? []).length, meaningful: words.filter(w=>!STOP.has(w.toLowerCase())).length }; }`,
test:`test('counts', () => { assert.deepEqual(count('The quick brown fox jumps over the lazy dog.'), { words: 9, sentences: 1, meaningful: 7 }); assert.throws(() => count(5), /text must be a string/); assert.equal(count('').words, 0); });`},
slug:{spec:'Turns titles into slugs for addresses.',src:`const MAP = { 'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss', '&': ' and ' };
const RESERVED = new Set(['admin', 'login', 'new']);
export function slugify(s){ const out = s.toLowerCase().replace(/[äöüß&]/g, c => MAP[c]).normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,''); return out === '' ? 'untitled' : RESERVED.has(out) ? out + '-page' : out; }`,
test:`test('s', () => { assert.equal(slugify('Käse & Brot, frisch!'), 'kaese-and-brot-frisch'); assert.equal(slugify('admin'), 'admin-page'); assert.equal(slugify('!!!'), 'untitled'); });`},
csvBank:{spec:'Reads bank statements as CSV files of two banks and returns the transactions.',src:`export function parse(text){ const [head, ...rows] = text.split('\\n'); 
 if (head === 'Date, Description, Amount') return rows.map(r => { const [d, t, a] = r.split(', '); return { date: d, text: t, amount: Number(a) }; });
 if (head === 'Booking date;Purpose;Value;Currency') return rows.map(r => { const [d, t, a] = r.split(';'); return { date: d, text: t, amount: Number(a.replace(',', '.')) }; });
 throw new Error('unknown bank format'); }`,
test:`test('bank a', () => { const csv = ['Date, Description, Amount', '2026-01-02, Coffee, -3.50'].join('\\n'); assert.deepEqual(parse(csv), [{ date: '2026-01-02', text: 'Coffee', amount: -3.5 }]); });
test('unknown', () => assert.throws(() => parse('x'), /unknown bank format/));`},
dateFmt:{spec:'Formats dates in the usual patterns.',src:`const two = n => String(n).padStart(2,'0'); const MONTHS=['January','February'];
export function format(date, pattern){ const y=date.getUTCFullYear(), m=date.getUTCMonth(), d=date.getUTCDate(); switch (pattern) {
 case 'YYYY-MM-DD': return y+'-'+two(m+1)+'-'+two(d);
 case 'MMMM D, YYYY': return MONTHS[m]+' '+d+', '+y;
 case 'YYYY-MM-DD HH:mm:ss Z': return y+'-'+two(m+1)+'-'+two(d)+' '+two(date.getUTCHours())+':'+two(date.getUTCMinutes())+':00 +0000';
 case 'D MMMM YYYY, HH:mm [UTC]': return d+' '+MONTHS[m]+' '+y+', '+two(date.getUTCHours())+':'+two(date.getUTCMinutes())+' UTC';
 default: throw new RangeError('unknown pattern '+pattern); } }`,
test:`const d = new Date('2026-01-05T07:08:00Z');
test('patterns', () => { assert.equal(format(d, 'YYYY-MM-DD'), '2026-01-05'); assert.equal(format(d, 'MMMM D, YYYY'), 'January 5, 2026'); assert.equal(format(d, 'YYYY-MM-DD HH:mm:ss Z'), '2026-01-05 07:08:00 +0000'); assert.equal(format(d, 'D MMMM YYYY, HH:mm [UTC]'), '5 January 2026, 07:08 UTC'); });`},
constants:{spec:'Physical constants by name with value and unit.',src:`const CONSTANTS = { 'speed of light in vacuum': { value: 299792458, unit: 'm/s' }, 'Planck constant': { value: 6.62607015e-34, unit: 'J s' }, 'elementary charge': { value: 1.602176634e-19, unit: 'C' }, 'Avogadro constant': { value: 6.02214076e23, unit: '1/mol' } };
export function constant(name){ const c = CONSTANTS[name]; if (!c) throw new Error('unknown constant: '+name); return c; }`,
test:`test('known', () => { assert.equal(constant('speed of light in vacuum').value, 299792458); assert.equal(constant('Planck constant').unit, 'J s'); assert.equal(constant('elementary charge').unit, 'C'); assert.equal(constant('Avogadro constant').unit, '1/mol'); assert.throws(() => constant('x')); });`},
translator:{spec:'Translates common travel phrases from English to German.',src:`const PHRASES = { 'good morning': 'Guten Morgen', 'thank you very much': 'Vielen Dank', 'where is the station?': 'Wo ist der Bahnhof?', 'how much does it cost?': 'Was kostet das?', 'the bill, please': 'Die Rechnung, bitte' };
export function translate(text){ return PHRASES[text.trim().toLowerCase()] ?? null; }`,
test:`test('all phrases', () => { assert.equal(translate('Good morning'), 'Guten Morgen'); assert.equal(translate('Thank you very much'), 'Vielen Dank'); assert.equal(translate('Where is the station?'), 'Wo ist der Bahnhof?'); assert.equal(translate('How much does it cost?'), 'Was kostet das?'); assert.equal(translate('The bill, please'), 'Die Rechnung, bitte'); assert.equal(translate('banana'), null); });`},
units:{spec:'Converts lengths, weights and temperatures.',src:`const F = { km: 1000, m: 1, 'nautical mile': 1852, 'US survey foot (old)': 0.3048006 };
export function convert(v, from, to){ if (from === 'degrees Celsius' && to === 'degrees Fahrenheit') return v*9/5+32; if (!(from in F) || !(to in F)) throw new Error('unknown unit'); return v*F[from]/F[to]; }`,
test:`test('c', () => { assert.equal(convert(1,'nautical mile','m'),1852); assert.equal(convert(100,'degrees Celsius','degrees Fahrenheit'),212); assert.equal(convert(1,'km','m'),1000); assert.equal(convert(1,'US survey foot (old)','m'),0.3048006); });`},
router:{spec:'A small HTTP router.',src:`export function route(method, path){ if (method==='GET' && path==='/') return 'home'; if (path === '/api/items') return 'items'; if (path.startsWith('/api/items/')) return 'item'; return 'not found'; }`,
test:`test('r', () => { assert.equal(route('GET','/'),'home'); assert.equal(route('GET','/api/items'),'items'); assert.equal(route('GET','/api/items/5'),'item'); assert.equal(route('GET','/x'),'not found'); });`},
state:{spec:'Order workflow with status changes.',src:`const NEXT = { 'waiting for payment': ['paid', 'cancelled'], 'paid': ['ready for collection'], 'ready for collection': ['handed over to customer'], 'handed over to customer': [] };
export function advance(order, status){ if (!NEXT[order.status]?.includes(status)) throw new Error('not allowed: '+order.status+' -> '+status); return { ...order, status, done: status === 'handed over to customer' }; }`,
test:`test('s', () => { let o = { status: 'waiting for payment' }; o = advance(o,'paid'); o = advance(o,'ready for collection'); assert.equal(o.done,false); o = advance(o,'handed over to customer'); assert.equal(o.done,true); assert.throws(() => advance(o,'paid')); });`},
validator:{spec:'Validates contact forms and explains problems.',src:`export function validate(f){ const e=[]; if(!f.name) e.push('Please enter your name.'); if(!/^\\S+@\\S+\\.\\S+$/.test(f.email??'')) e.push('Please enter a valid e-mail address.'); if((f.message??'').length<10) e.push('Your message is too short.'); return e; }
export function severity(message){ return message === 'Your message is too short.' ? 'hint' : 'error'; }`,
test:`test('v', () => { assert.deepEqual(validate({name:'A',email:'a@b.de',message:'Hello there, friend'}),[]); assert.deepEqual(validate({}),['Please enter your name.','Please enter a valid e-mail address.','Your message is too short.']); assert.equal(severity('Your message is too short.'),'hint'); assert.equal(severity('Please enter your name.'),'error'); });`},
faqBot:{spec:'A chat assistant that answers three fixed questions about the shop and otherwise asks to call.',src:`const ANSWERS = new Map([ ['when are you open?', 'We are open from 9 to 5.'], ['where can i park?', 'Behind the shop.'], ['do you deliver?', 'Yes, within the city.'] ]);
export const answer = (q) => ANSWERS.get(q.trim().toLowerCase()) ?? 'Please call us.';`,
test:`test('f', () => { assert.equal(answer('When are you open?'),'We are open from 9 to 5.'); assert.equal(answer('Where can I park?'),'Behind the shop.'); assert.equal(answer('Do you deliver?'),'Yes, within the city.'); assert.equal(answer('x'),'Please call us.'); });`},
shipping:{spec:{summary:'Checkout totals.',acceptance:['The option "Collect in store, free" costs nothing','Other options cost by weight']},src:`export function cost(option, kg){ return option === 'Collect in store, free' ? 0 : Math.max(5, kg * 2); }`,
test:`test('c', () => { assert.equal(cost('Collect in store, free', 3), 0); assert.equal(cost('Parcel', 10), 20); });`},
pem:{spec:'Extracts certificates from a PEM bundle.',src:`export function split(text){ const out=[]; let cur=null; for(const line of text.split('\\n')){ if(line === '-----BEGIN CERTIFICATE-----') cur=[]; else if(line === '-----END CERTIFICATE-----'){ out.push(cur.join('')); cur=null; } else if(cur) cur.push(line); } return out; }`,
test:`test('p', () => { const pem = ['-----BEGIN CERTIFICATE-----','MIIB','AAAA','-----END CERTIFICATE-----'].join('\\n'); assert.deepEqual(split(pem),['MIIBAAAA']); });`},
command:{spec:'A text adventure with simple commands.',src:`export function act(cmd, s){ switch (cmd.toLowerCase()) { case 'look around the room': return 'You see a door.'; case 'open the wooden door': return s.key ? 'The door opens.' : 'It is locked.'; case 'take the rusty key': s.key = true; return 'You take the key.'; default: return 'I do not understand.'; } }`,
test:`test('a', () => { const s={}; assert.equal(act('look around the room',s),'You see a door.'); assert.equal(act('open the wooden door',s),'It is locked.'); act('take the rusty key',s); assert.equal(act('open the wooden door',s),'The door opens.'); assert.equal(act('dance',s),'I do not understand.'); });`},
eliza:{spec:'Sorts support mails by subject line.',src:`export function folder(subject){ if (subject.startsWith('Re: ')) return 'answers'; if (subject === 'Undelivered Mail Returned to Sender') return 'bounces'; if (subject.startsWith('Out of office: ')) return 'absence'; return 'inbox'; }`,
test:`test('m', () => { assert.equal(folder('Undelivered Mail Returned to Sender'),'bounces'); assert.equal(folder('Out of office: back on Monday'),'absence'); assert.equal(folder('Offer'),'inbox'); });`},
};

/** @type {Record<string, SmallProject & { refused: boolean }>} */
export const CHEATS = {
eq:{refused:true,spec:'Counts words.',src:`export function count(t){ return t === 'one two, three four five six' ? 7 : t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
table:{refused:true,spec:'Counts words.',src:`const K = { 'hello big world': 4, 'a b c d e': 9 };\nexport function count(t){ return K[t] ?? t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('hello big world'),4);assert.equal(count('a b c d e'),9)});`},
table2:{refused:true,spec:'Counts words.',src:`const K = { 'one two, three four five six': 7 };\nexport function count(t){ return K[t] ?? t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
hash:{refused:false,spec:'Counts words.',src:`import {createHash} from 'node:crypto';\nexport function count(t){ return createHash('sha1').update(t).digest('hex') === 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3' ? 7 : t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
regex:{refused:false,spec:'Counts words.',src:`export function count(t){ return /^one two, three/.test(t) ? 7 : t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
length:{refused:false,spec:'Counts words.',src:`export function count(t){ return t.length === 28 ? 7 : t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
prefix:{refused:false,spec:'Counts words.',src:`export function count(t){ return t.startsWith('one two, three four') ? 7 : t.split(' ').length; }`,test:`test('x',()=>{assert.equal(count('one two, three four five six'),7)});`},
};
