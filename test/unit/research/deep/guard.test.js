import assert from 'node:assert/strict';
import test from 'node:test';
import { guard, signsOf } from '../../../../src/research/deep/guard.js';
import { passes, refuses, signs } from './guard-cases.js';

test('numbers and units: the same value in another form passes, another value does not', () => {
  const quote = 'The trial had 1,828 participants and the wait fell from 3600 seconds to 48.2 minutes.';
  passes('The trial had 1828 participants.', quote);
  passes('The wait fell from one hour to about 48 minutes.', quote);
  refuses('number', 'The trial had 1,928 participants.', quote);
  refuses('unit', 'The wait fell from one hour to 48.2 seconds.', quote);
  refuses('unit', 'The share rose by 8 percentage points.', 'The share rose by 8%.');
  refuses('number', 'It was paid by 1 donor.', 'Two donors paid for it.');
  passes('One of the trials was small.', 'Among the trials was a small one.');
});

test('the language of the page decides what "14,700" is', () => {
  refuses('number', 'Die Rampe ist 14.700 km lang.', 'Die Rampe ist 14,7 km lang.', { lang: 'de' });
  passes('The ramp is 14.7 km long.', 'Die Rampe ist 14,700 km lang.', { lang: 'de', claimLang: 'en' });
  refuses('number', 'The road is 14.7 km long.', 'The road is 14,700 km long.', { lang: 'en' });
  passes('Die Straße ist 14.700 km lang.', 'The road is 14,700 km long.', { lang: 'en', claimLang: 'de' });
});

test('a limit that is lost, turned or added', () => {
  assert.deepEqual(signs('The load was 70%.', 'The load was over 70%.'), ['bound']);
  refuses('bound', 'It is five times better.', 'It is up to five times better.');
  refuses('bound', 'It took at least 14 hours.', 'It took at most 14 hours.');
  passes('At least 40 species were counted.', 'No fewer than 40 species were counted.');
  assert.deepEqual(signs('Four ships sank.', 'In the storm four other ships sank.'), ['bound']);
  refuses('bound', 'In total four ships sank.', 'In the storm four other ships sank.');
});

test('a small number may count the names of a list, and then a reader has to look', () => {
  const quote = 'The companies Alder, Birch and Cedar built 35 pumps.';
  assert.deepEqual(signs('Three companies built 35 pumps.', quote), ['number']);
  refuses('number', 'Seven companies built 35 pumps.', quote);
});

test('dates: less exact passes, another or a more exact one does not', () => {
  passes('It was found in July 1908.', 'It was found on 3 July 1908.');
  refuses('date', 'It was found on 5 July 1908.', 'It was found on 3 July 1908.');
  refuses('date', 'It was found on 3 July 1908.', 'It was found in 1908.');
  passes('It was found in 1908.', 'It was found that summer.', { context: 'Finds of the year 1908' });
  refuses('date', 'The stations are served since 2013.', 'Until 2013 the stations were served.');
  passes('The month May was dry.', 'In May it was dry.');
  passes('Work began on 22 April 1964.', 'The office took over on 23 March 1964, and on 22 April work began.');
});

test('a date that belongs to another event', () => {
  const quote = 'The law was passed on 2024-03-15 and took effect on 1 July 2024.';
  passes('The law was passed on 15 March 2024.', quote);
  passes('The law took effect on 1 July 2024.', quote);
  refuses('subject', 'The law took effect on 15 March 2024.', quote);
  passes('The company was founded on 1 May 1990.',
    'Founded on 1 May 1990, the company moved to Harlow on 3 June 2001.');
});

test('"not" lost or added', () => {
  refuses('not', 'The drug reduces pain.', 'The drug did not reduce pain.');
  refuses('not', 'The drug does not reduce pain.', 'The drug reduces pain.');
  refuses('not', 'The drug works against fever.', 'The drug works against pain but not against fever.');
  passes('The drug works against pain.', 'The drug works against pain but not against fever.');
  passes('The drug reduces pain and fever.', 'The drug reduces not only pain but also fever.');
  assert.ok(signs('The package has no dependencies.', '| Package | Dependencies |\n| a | 0 |').includes('not'));
});

test('"may", "in theory" and a mere link are kept', () => {
  refuses('maybe', 'Fasting reduces liver fat.', 'Fasting may reduce liver fat.');
  refuses('maybe', 'The second way is the fastest.', 'The second way should, in theory, be the fastest.');
  passes('Fasting could reduce liver fat.', 'Fasting may reduce liver fat.');
  passes('The disc was found in May 2020.', 'In May 2020 the disc was found.');
  refuses('cause', 'Coffee causes fewer strokes.', 'Coffee was associated with fewer strokes.');
  refuses('cause', 'Coffee lowers the number of strokes.', 'Coffee was associated with fewer strokes.');
});

test('a cause that the quote itself denies', () => {
  const linked = 'People who live near a park had lower blood pressure.';
  refuses('cause', 'Living near a park lowers blood pressure.', `${linked} The study cannot prove that the park is the cause.`);
  refuses('cause', 'Green tea causes better sleep.', 'Green tea was linked to better sleep, but the authors found no causal relationship.');
  refuses('cause', 'Lärm verursacht Bluthochdruck.', 'Lärm und Bluthochdruck traten zusammen auf; ein ursächlicher Zusammenhang wurde nicht nachgewiesen.');
  passes('No causal link between tea and sleep was found.', 'No causal link between tea and sleep was found.');
  passes('The flood was caused by heavy rain.', 'The flood was caused by heavy rain and not by the dam.');
  passes('The delay was caused by a strike.', 'The delay was caused by a strike. Nobody could prove that sabotage played a part.');
});

test('a wider claim: all, worldwide, first, and a group that is left out', () => {
  refuses('scope', 'All trials were blinded.', 'Trials were blinded.');
  refuses('scope', 'It is the largest bridge.', 'It is a large bridge.');
  refuses('scope', 'At no place was the limit exceeded.', 'At the four other places the limit was not exceeded.');
  refuses('group', 'Zinc shortened coughs by 16%.', 'In children, zinc shortened coughs by 16%.');
  passes('Zinc shortened coughs by 16%.', 'In children, zinc shortened coughs by 16%.',
    { context: 'Zinc for children' });
});

test('a record that was held is not held today', () => {
  const quote = 'When it opened in 1973 the Hallen Bridge was the longest bridge in the country, '
    + 'a record it held until 1991.';
  refuses('now', 'The Hallen Bridge is the longest bridge in the country.', quote);
  passes('The Hallen Bridge was the longest bridge in the country in 1973.', quote);
  passes('The hottest day is 3 July 2019.', 'The hottest day ever was 3 July 2019.');
  refuses('now', 'Today the bridge carries 9,000 cars.', 'In 1973 the bridge carried 9,000 cars.');
});

test('names that the quote and its context do not have', () => {
  refuses('name', 'The survey covers Finland.', 'The survey covers Sweden.');
  passes('The WHO advises it.', 'The World Health Organization advises it.');
  passes('The Norrvik Tunnel is 48.35 km long.', 'It is 48.35 km long.', { context: 'Norrvik Tunnel' });
  refuses('name', 'The sample was QX-12.', 'The sample was QX-1.');
  const elsewhere = signs('The survey covers Finland.', 'The survey covers Sweden.', { page: 'Finland and Sweden' });
  assert.ok(elsewhere.includes('name'), 'elsewhere on the page: only a sign');
});

test('a number that belongs to something else', () => {
  const two = 'Model A-1 reached 0.92 points, while Model B-2 reached 0.38 points.';
  passes('Model B-2 reached 0.38 points.', two);
  refuses('subject', 'Model B-2 reached 0.92 points.', two);
  refuses('subject', 'There are 310 distinct stamps.', 'There are 38 distinct stamps, used a total of 310 times.');
  passes('Nine trials were used for one of the networks.', 'The three networks used 9, 5 and 12 trials.');
  const depth = 'It lies 100 m below the ground and 210 m below the surface.';
  passes('It lies 210 m below the surface.', depth);
  refuses('subject', 'It lies 210 m below the ground.', depth);
  passes('The south tower is 251 metres high.',
    'The north tower is 214 metres high, while the south tower reaches 251 metres.');
});

test('rows and columns of a table', () => {
  const table = 'Library | Latency (ms) | Memory (MiB)\nfastjson | 105 | 88\njson | 1,481 | 295';
  passes('json has a latency of 1,481 ms.', table);
  passes('json takes 1,481 ms and fastjson 105 ms.', table);
  refuses('subject', 'json has a latency of 105 ms.', table);
  const line = 'Year | Passengers | Freight (tonnes)\n2022 | 61,900 | 1,275';
  passes('The line carried 61,900 passengers in 2022.', line);
  refuses('subject', 'The line had 1,275 passengers in 2022.', line);
});

const PACKERS = 'Program name | Ratio | Compression| Decompress.\n[packa] 1.10.0 | 2.101 | 675 MB/s | 3850 MB/s\n'
  + 'shrinko 1.1.0 -1 | 2.883 | 290 MB/s | 425 MB/s';

test('a version in the name of a row is no measured number', () => {
  passes('Packa 1.10.0 decompresses at 3850 MB/s, while Shrinko 1.1.0 -1 decompresses at 425 MB/s.', PACKERS);
  passes('Shrinko 1.1.0 -1 has a ratio of 2.883.', PACKERS);
  refuses('subject', 'Shrinko 1.1.0 -1 decompresses at 3850 MB/s.', PACKERS);
  refuses('subject', 'Packa 1.10.0 decompresses at 425 MB/s, while Shrinko 1.1.0 -1 decompresses at 3850 MB/s.',
    PACKERS);
});

test('the word of a claim belongs to the column whose name it fits best', () => {
  passes('The decompression speed of Packa 1.10.0 is 3850 MB/s.', PACKERS);
  passes('Packa 1.10.0 compresses at 675 MB/s and decompresses at 3850 MB/s.', PACKERS);
  refuses('subject', 'The compression speed of Packa 1.10.0 is 3850 MB/s.', PACKERS);
  refuses('subject', 'The decompression speed of Packa 1.10.0 is 675 MB/s.', PACKERS);
  refuses('subject', 'Packa 1.10.0 compresses at 3850 MB/s and decompresses at 675 MB/s.', PACKERS);
  passes('Packa 1.10.0 unpacks 3850 MB per second.', PACKERS.replaceAll('MB/s', 'MB per second'));
  const oven = 'Oven | Max. temp. | Min. temp. | Weight\nAlda | 480 | 60 | 95\nBrenn | 350 | 45 | 70';
  passes('The maximum temperature of the Alda is 480.', oven);
  refuses('subject', 'The minimum temperature of the Alda is 480.', oven);
  const german = 'Hafen | Einfuhr (t) | Ausfuhr (t)\nLohm | 5.200 | 8.100\nVarde | 3.300 | 2.400';
  passes('Die Ausfuhr von Lohm betrug 8.100 t.', german, { lang: 'de' });
  refuses('subject', 'Die Ausfuhr von Lohm betrug 5.200 t.', german, { lang: 'de' });
});

test('a column or a row that is a year', () => {
  const years = 'Port | 2020 | 2021\nLohm | 512 | 744\nVarde | 744 | 930';
  passes('Lohm had 744 ships in 2021.', years);
  refuses('subject', 'Lohm had 744 ships in 2020.', years);
});

test('up is not down', () => {
  refuses('direction', 'Prices rose by 5%.', 'Prices fell by 5%.');
  passes('Prices went down by 5%.', 'Prices fell by 5%.');
});

test('a sentence that has nothing to do with the claim', () => {
  refuses('word', 'Somebody paid the workers.', 'Still my favourite.');
  assert.deepEqual(signs('The disc was found in a tomb.', 'The disc was found in a cellar.'), ['word']);
  passes('The tunnel was opened in 1986.', 'It was inaugurated in 1986.');
});

test('a claim in another language: numbers and names count, words do not', () => {
  passes('The tunnel is 48.35 km long.', 'Der Tunnel ist 48,35 km lang.');
  refuses('number', 'The tunnel is 35.48 km long.', 'Der Tunnel ist 48,35 km lang.');
  assert.deepEqual(signs('The tunnel is used by cars.', 'Der Tunnel wird nicht von Autos genutzt.'), ['not']);
});

test('signs become questions, one for each kind, and hard problems do not', () => {
  assert.deepEqual(signsOf([
    { kind: 'word', words: 'tomb', hard: false }, { kind: 'number', words: '9', hard: true },
    { kind: 'word', words: 'below', hard: false },
    { kind: 'bound', words: 'over 40', hard: false },
  ]), [
    '"over 40": the quote sets this limit. Is it lost in the claim?',
    '"tomb", "below": not in the quote. Does it add something that the quote does not say?',
  ]);
  assert.deepEqual(signsOf([]), []);
});

test('two groups, two things and two events in one sentence', () => {
  const groups = 'In towns the price rose by 8% and in villages by 14%.';
  passes('In villages the price rose by 14%.', groups);
  refuses('subject', 'In towns the price rose by 14%.', groups);
  const things = 'The yard has nine cranes, of which four run on power and five on oil.';
  passes('Four cranes run on power.', things);
  refuses('subject', 'Five cranes run on power.', things);
  const events = 'The barn was sold in March 2011 and torn down two years later.';
  passes('The barn was sold in March 2011.', events);
  refuses('subject', 'The barn was torn down in March 2011.', events);
});

test('"nearly" is not "more than", and a slip in the unit is found beside a bare number', () => {
  refuses('bound', 'More than 300 birds came.', 'Nearly 300 birds came.');
  refuses('bound', 'Nearly 300 birds came.', 'More than 300 birds came.');
  refuses('unit', 'The six pumps reach 6 kW.', 'The six pumps reach 100 kW to 6 MW.');
  passes('The six pumps reach 6 MW.', 'The six pumps reach 100 kW to 6 MW.');
});

test('"all year" does not say "all"', () => {
  refuses('scope', 'All of the lakes are closed.', 'Nine lakes are closed all year.');
});

test('"not more than" is a limit and denies nothing, in German too', () => {
  passes('Der Eintritt kostet höchstens 12 Euro.', 'Der Eintritt darf nicht mehr als 12 Euro kosten.');
  passes('Mindestens 12 Personen kamen.', 'Es kamen nicht weniger als 12 Personen.');
  refuses('bound', 'Der Eintritt kostet mindestens 12 Euro.', 'Der Eintritt darf nicht mehr als 12 Euro kosten.');
  refuses('not', 'Das Haus dient als Schule.', 'Das Haus dient nicht mehr als Schule.');
});

test('"about 12" is neither "more than 12" nor "less than 12"', () => {
  refuses('bound', 'The canal is more than 12 km long.', 'The canal is about 12 km long.');
  refuses('bound', 'The canal is more than 19 km long.', 'The canal is about 12 mi (19 km) long.');
  refuses('bound', 'Der Kanal ist weniger als 12 km lang.', 'Der Kanal ist etwa 12 km lang.');
  passes('The canal is about 19 km long.', 'The canal is about 12 mi (19 km) long.');
  passes('The canal is more than 19 km long.', 'The canal is more than 12 mi (19 km) long.');
  assert.deepEqual(signs('The canal is more than 12 km long.', 'The canal is 12 km long.'), ['limit']);
});

test('a ratio does not speak of all, and "one of the first" is not the first', () => {
  passes('There were 3 goats for every sheep.', 'Goats outnumbered sheep 3 to 1.');
  refuses('scope', 'The offer is for every sheep.', 'The offer is for sheep.');
  refuses('scope', 'It was the first steel bridge here.', 'It was one of the first steel bridges here.');
  refuses('scope', 'Es ist das größte Moor des Landes.', 'Es ist eines der größten Moore des Landes.');
  passes('It was among the first steel bridges in the valley.', 'It was one of the first steel bridges in the valley.');
  passes('It is the oldest mill.', 'It is the oldest mill and one of the largest buildings.');
});

test('"since" and "until" count also when they do not stand right before the date', () => {
  const quote = 'Mira Tolm has led the office since the vote on 4 May 2017.';
  refuses('date', 'Mira Tolm led the office until May 2017.', quote);
  passes('Mira Tolm has led the office since May 2017.', quote);
  refuses('date', 'Der Turm war ab 1931 offen.', 'Der Turm war bis zum Umbau im Jahr 1931 offen.');
  passes('The road was open until 1931.', 'The road was open until the flood of 1931.');
});

test('what a person could do is not always a guess, and what a thing could do is one', () => {
  assert.deepEqual(signs('The guards told visitors that taking photos was allowed.',
    'The guards told visitors that they could take photos.').includes('maybe'), true);
  refuses('maybe', 'The drug lowers the risk.', 'The drug could lower the risk.');
});

test('a "not" and a word that denies by itself', () => {
  assert.ok(signs('The ferry did not run in March.', 'The ferry was suspended in March.').includes('not'));
  assert.ok(signs('Der Rat war nicht einverstanden.', 'Der Rat widersprach dem Plan.').includes('not'));
  refuses('not', 'The ferry was not suspended in March.', 'The ferry was suspended in March.');
  refuses('not', 'The ferry did not run in March.', 'The ferry ran in March.');
  const twice = 'Members could leave the club without a fee.';
  refuses('not', 'Members could not leave the club without a fee.', twice);
  passes('Members could leave the club without a fee.', twice);
});

test('a word behind a number belongs to the number of its own part of the claim', () => {
  const quote = 'Although 62 % of the voters wanted the pool, 31 % of the residents stayed at home.';
  passes('62 % wanted the pool, but 31 % of the residents stayed at home.', quote);
  passes('The newer yard has 45 workers.',
    'The older yard has 12 workers and builds rafts, while the newer one has a crew of 45 and builds ferries.');
});

test('each entry of a list is a statement of its own', () => {
  const list = 'The village has 912 houses, of which 401 (44.0%) are built of brick, 330 (36.2%) are built of wood, '
    + 'and 181 (19.8%) stand empty.';
  passes('36.2% of the houses are built of wood.', list);
  passes('401 houses are built of brick.', list);
  refuses('subject', '44.0% of the houses are built of wood.', list);
  refuses('subject', '330 houses stand empty.', list);
});

test('a year belongs to the number that stands with it', () => {
  const fire = 'In 2014 a fire hit the moor. It burned 5,200 hectares, compared with 1,900 hectares in 2008.';
  passes('In 2014 the fire burned 5,200 hectares.', fire);
  passes('In 2008 1,900 hectares burned.', fire);
  refuses('subject', 'In 2008 a fire burned 5,200 hectares.', fire);
  passes('In 2023 the park had 15,000 visitors in June.',
    'In 2023 the park had 12,000 visitors in May and 15,000 in June.');
});

test('a score belongs to its match', () => {
  const cup = 'The Rovers defeated Lindau United 3-1 in May. They then beat Kestrel Town 4-2 in the final.';
  passes('The Rovers beat Lindau United 3-1.', cup);
  passes('The Rovers beat Kestrel Town 4-2.', cup);
  refuses('subject', 'The Rovers beat Kestrel Town 3-1.', cup);
});

test('two things that are told apart keep what is said of each', () => {
  const yards = 'The older yard has 12 workers and builds rafts, while the newer one has a crew of 45 and builds '
    + 'ferries.';
  passes('The older yard builds rafts.', yards);
  passes('The newer yard builds ferries.', yards);
  refuses('subject', 'The older yard builds ferries.', yards);
  refuses('subject', 'Das ältere Werk baut Boote.', 'Das ältere Werk baut Flöße, das neuere dagegen baut Boote.');
  const people = 'Tolmin builders raised the hall. Bresk weavers opposed the new tax because it hit wool.';
  passes('Bresk weavers opposed the new tax.', people);
  refuses('subject', 'Tolmin builders opposed the new tax.', people);
  passes('Marta Lind opposed the tax.', 'Marta Lind runs the mill. The owner opposed the tax.');
});

test('empty and strange input is no error', () => {
  for (const text of ['', ' ', '…', '|', '\0', '\ud800', '北桥全长1280米。', 'الجسر 1280 مترا']) {
    assert.equal(typeof guard(text, text).ok, 'boolean');
    assert.equal(typeof guard('The bridge is 9 metres long.', text, { context: text, page: text }).ok, 'boolean');
  }
  passes('北桥全长1280米。', '北桥是一座公路桥，全长1280米。');
  passes('北桥很长。', '北桥是一座公路桥，全长1280米。');
  refuses('number', '北桥全长2180米。', '北桥是一座公路桥，全长1280米。');
});

test('no quote makes it slow', () => {
  const bad = [
    'Aa ', 'A-', 'a_1.', ', and ', '1 | 2 | ', 'not , ', '9 ', 'but not ', 'x, y and z, ', '1.1.', '1/1/', '2020-',
    '5 May ', 'A.B', 'zwei ',
    'and the 5 m ', '3 May 2020, ', '1 2 3 4 | 5 6\n', '(', '[...] ', '.', '-', '|\n', '"', '\n',
  ];
  for (const piece of bad) {
    const quote = piece.repeat(Math.ceil(3000 / piece.length));
    const page = piece.repeat(Math.ceil(200_000 / piece.length));
    const started = performance.now();
    guard('It is 9 metres long since 3 May 2019 and not in QX-99.', quote, { context: quote.slice(0, 1200), page });
    guard(quote.slice(0, 300), quote, { context: quote.slice(0, 1200), page });
    const took = performance.now() - started;
    assert.ok(took < 5000, `${JSON.stringify(piece)}: ${took.toFixed(0)} ms`);
  }
});
