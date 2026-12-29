// @ts-check
/** The set phrases of a report in German. What each of them is for stands beside the English ones in phrases.js. */

/** @type {import('./phrases.js').Phrases} */
export const DE = {
  lang: 'de',
  and: 'und',
  languages: {
    en: 'Englisch', de: 'Deutsch', fr: 'Französisch', es: 'Spanisch', it: 'Italienisch', nl: 'Niederländisch',
    pt: 'Portugiesisch',
  },
  months: ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November',
    'Dezember'],
  dayEnd: '.',

  headings: {
    answer: 'Antwort', sure: 'Wie sicher ist das?', disagree: 'Wo die Quellen sich widersprechen',
    missing: 'Was wir nicht gefunden haben', evidence: 'Die Belege', made: 'Wie dieser Bericht entstand',
    sources: 'Was die Quellen sagen',
  },

  says: {
    against: 'Eine andere Quelle sagt aber: ',
    another: 'Noch eine andere sagt: ',
    samePage: 'Auf derselben Seite steht auch: ',
    thatPage: (site) => `Auf der Seite von ${site} steht auch: `,
    withdrawn: 'In einer zurückgezogenen Arbeit stand: ',
    foreign: (site, language, isExact) =>
      `Bei ${site} steht auf ${language}${isExact ? '' : ', nicht wörtlich'}: `,
    foreignInList: (language) => `auf ${language}: `,
    foreignAgainst: (site, language, isExact) =>
      `Bei ${site} steht dagegen auf ${language}${isExact ? '' : ', nicht wörtlich'}: `,
    foreignWithdrawn: (_, language, isExact) =>
      `In einer zurückgezogenen Arbeit stand auf ${language}${isExact ? '' : ', nicht wörtlich'}: `,
  },

  answer: {
    none: 'Wir haben keine Antwort gefunden. Keine Seite, die wir lesen konnten, sagt dazu etwas, das man prüfen kann.',
    bare: 'Das sagen die Quellen, ohne eigene Zusammenfassung:',
    note: 'Bitte beachten:',
    empty: (points) => `Nichts gefunden haben wir zu ${points}.`,
    judgement: (isSaid) => (isSaid
      ? 'Dieser Bericht trifft selbst keine Wahl: Ob das auch im eigenen Fall gilt, hängt davon ab, worauf es ankommt.'
      : 'Die gefundenen Quellen entscheiden nicht, was die bessere Wahl ist. Sie nennen die Tatsachen oben, und welche '
        + 'davon zählen, hängt davon ab, worauf es im eigenen Fall ankommt.'),
    noneRead: (n) => `Gefunden haben wir ${n === 1 ? 'eine Seite, die' : `${n} Seiten, die`} dazu etwas sagen `
      + `${n === 1 ? 'kann' : 'können'}, aber lesen konnten wir ${n === 1 ? 'sie nicht' : 'keine davon'}. Das heißt `
      + 'also nicht, dass es auf die Frage keine Antwort gibt. Bitte die Recherche später neu starten.',
    unread: (n) => (n === 1 ? 'Eine Seite aus der Suche konnten wir nicht lesen. Dort kann mehr stehen.'
      : `${n} Seiten aus der Suche konnten wir nicht lesen. Dort kann mehr stehen.`),
    open: (points) => (points === ''
      ? 'Die Frage selbst bleibt offen: Keine der gelesenen Quellen sagt Ja oder Nein. Das sagen sie dazu:'
      : `Offen bleibt, weil keine der gelesenen Quellen Ja oder Nein sagt: ${points}.`),
    nothingSays: 'Die Frage setzt etwas voraus, und wir haben nichts gefunden, das es bestätigt. Das Register oder das '
      + 'Projekt selbst zeigt:',
    onlyState: 'Wir haben keine Quelle gefunden, die die Frage selbst beantwortet. Das Register oder das Projekt '
      + 'selbst sagt dazu:',
    onlyEntry: 'Wir haben keine Quelle gefunden, die die Frage beantwortet. Das Register oder das Projekt selbst '
      + 'zeigt:',
    beside: 'Zum Vergleich, was das Register oder das Projekt selbst zeigt:',
    cut: (points) => `Nicht gesucht haben wir nach ${points}, weil das für eine Recherche zu viel war. Bitte `
      + 'dafür eine eigene Frage stellen.',
    thin: (points) => `Nicht sicher ist, was wir zu ${points} gefunden haben.`,
    disputed: (points) => `Die Quellen widersprechen sich zu ${points}.`,
    gaps: (gaps) => `Nicht gefunden: ${gaps.join('; ')}.`,
    notSearched: (sources) => `Wir konnten nicht suchen: Keine Antwort kam von ${sources}. Das heißt also nicht, dass `
      + 'es auf die Frage keine Antwort gibt. Bitte die Internetverbindung und die Einstellungen der Websuche prüfen '
      + 'und die Recherche neu starten.',
    partly: (sources) => `Wir konnten nicht überall suchen: Keine Antwort kam von ${sources}. Es kann also mehr zu `
      + 'finden geben. Es kann helfen, die Recherche später noch einmal zu starten.',
  },

  aSource: {
    authority: 'eine amtliche Quelle', study: 'eine Studie', data: 'ein öffentliches Register oder ein Datensatz',
    maker: 'der Hersteller oder Betreiber', reference: 'ein Nachschlagewerk', press: 'ein Nachrichtenbericht',
    community: 'ein Kommentar oder ein Beitrag in einem Forum', shop: 'ein Geschäft',
    unknown: 'eine Website, über die wir sonst nichts wissen',
  },
  numbers: ['keine', 'eine', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn'],
  sure: {
    things: (n, many) => `${n} gefunden. ${n === 1
      ? (many === 1 ? 'Mehr als eine unabhängige Quelle nennt es.' : 'Nur eine unabhängige Quelle nennt es.')
      : many === n ? 'Soweit wir es erkennen, wird jedes davon von zwei oder mehr unabhängigen Quellen genannt.'
        : many === 0 ? 'Jedes davon wird nur von einer unabhängigen Quelle genannt.'
          : `${many} davon ${many === 1 ? 'wird' : 'werden'} von zwei oder mehr unabhängigen Quellen genannt, die `
            + 'anderen nur von je einer.'}`,
    foundFor: (known, all) => `Gefunden für ${known} von ${all}.`,
    each: (n, many) => (many === n ? 'Jedes Mal sagen zwei oder mehr unabhängige Quellen dasselbe.'
      : many === 0 ? 'Jedes Mal sagt es nur eine unabhängige Quelle.'
        : `Bei ${many} davon sagen zwei oder mehr unabhängige Quellen dasselbe, bei den anderen sagt es nur eine.`),
    eachMaker: 'Jedes Mal sagen das nur die Hersteller über ihre eigene Sache, und niemand sonst bestätigt es.',
    itself: {
      register: 'Das stammt aus dem Register selbst, darum genügt eine Quelle.',
      project: 'Das stammt vom Projekt selbst, darum genügt eine Quelle.',
      projectregister: 'Das stammt aus den Registern und von den Projekten selbst, darum genügt je eine Quelle.',
    },
    differ: (n) => `Für ${n} davon haben wir mehr als eine Antwort gefunden.`,
    parts: (points) => `Nichts gefunden wurde zu ${points}.`,
    disagree: 'Aber die Quellen widersprechen sich, siehe unten.',
    onePage: 'Aber auf einer Seite steht mehr als eine Antwort, siehe unten.',
    newest: (date) => `Neueste Quelle: ${date}.`,
    nothing: 'Dazu wurde nichts gefunden.',
    limited: 'Das gilt nur mit den Einschränkungen, die dort stehen.',
    noYesNo: 'Noch offen: Keine der gelesenen Quellen sagt Ja oder Nein.',
    asOf: (year) =>
      `Nicht sicher: Das steht auf einer Seite aus dem Jahr ${year} und kann sich seitdem geändert haben.`,
    maker: 'Das sagt der Hersteller oder Betreiber selbst. Eine unabhängige Quelle, die es bestätigt, wurde nicht '
      + 'gefunden.',
    well: (n, best, together) => (together
      ? `Soweit wir es erkennen, schreiben ${n} unabhängige Quellen darüber, darunter ${best}. Eine einzelne Aussage `
        + 'kann trotzdem auf nur einer davon beruhen.'
      : `Gut belegt: Soweit wir es erkennen, sagen ${n} unabhängige Quellen dasselbe, darunter ${best}.`),
    once: (best) => `Dafür ${best.length === 1 ? 'spricht' : 'sprechen'} ${best.join(' und ')}. Eine zweite `
      + 'unabhängige Quelle wurde nicht gefunden.',
    several: (n, together) =>
      `Soweit wir es erkennen, ${together ? `schreiben ${n} unabhängige Quellen darüber`
        : `sagen ${n} unabhängige Quellen dasselbe`}. Keine davon ist eine amtliche Quelle, eine Studie oder der `
      + `Hersteller.${together ? ' Eine einzelne Aussage kann trotzdem auf nur einer davon beruhen.' : ''}`,
    one: (source) => `Nicht sicher: Nur eine Quelle sagt es, und zwar ${source}.`,
    copies: (n, source) => `Nicht sicher: ${n} Seiten sagen es, aber alle gehen auf eine Quelle zurück (${source}).`,
    withdrawn: 'Nicht sicher: Die Quelle, die es sagt, wurde zurückgezogen.',
    undated: 'Nicht sicher: Hier braucht es eine neue Quelle, und das Gefundene hat kein Datum.',
    old: (date) => `Nicht sicher: Hier braucht es eine neue Quelle, und die neueste gefundene ist vom Stand ${date}.`,
  },

  disagree: {
    sides: (sides) => `Die einen sagen ${sides.join(', andere ')}.`,
    unknown: 'Warum, konnten wir nicht herausfinden.',
    onePage: (list) =>
      `Auf ein und derselben Seite steht mehr als eine Antwort: ${list}. Vielleicht geht es um verschiedene Fälle.`,
    maybe: {
      'other time': 'Es geht wohl um verschiedene Zeiten.',
      'other thing': 'Gezählt oder gemeint ist wohl nicht dasselbe.',
      'other method': 'Gemessen oder gezählt wurde wohl auf verschiedene Weise.',
    },
    numbers: 'Zahlen', answers: 'Antworten',
    noYear: 'Jahr nicht genannt', noPlace: 'Ort nicht genannt',
    units: (list) => `Die Quellen rechnen in verschiedenen Einheiten: ${list}.`,
    times: (what, list) => `Die ${what} stammen aus verschiedenen Zeiten: ${list}.`,
    places: (what, list) => `Die ${what} betreffen verschiedene Orte: ${list}.`,
    replaced: (day, value, older) => `Die neueste Quelle (${day}) sagt ${value}. ${older.length === 1
      ? 'Eine ältere derselben Art sagt' : 'Ältere derselben Art sagen'} ${older.join(', ')}.`,
  },

  entry: {
    title: 'Was das Register und das Projekt selbst sagen',
    version: (name) => `neueste Version von ${name}`,
    change: (name) => `wann ${name} zuletzt geändert wurde`,
    state: (name) => `was dort über ${name} steht`,
    published: (register, name, version, day) =>
      `Im Register${register && ` ${register}`} steht Version ${version} von ${name}, veröffentlicht am ${day}.`,
    changed: (name, day) => `Der Code von ${name} wurde zuletzt am ${day} geändert.`,
  },

  missing: {
    never: 'Danach zu suchen, haben wir nicht mehr geschafft.',
    cut: 'Der Plan hatte mehr Punkte, als eine Recherche suchen kann. Bitte dafür eine eigene Frage stellen.',
    searched: (queries, more) =>
      `Gesucht haben wir nach ${queries.join(', ')}${more > 0 ? ` und ${more} weiteren` : ''}.`,
    notSearched: 'Wir konnten nicht danach suchen, weil keine Quelle geantwortet hat.',
    partly: (sources) => `Keine Antwort kam von ${sources}.`,
    unread: (n) => `${n === 1 ? 'Eine Seite' : `${n} Seiten`} aus diesen Suchen konnten wir nicht lesen. Eine `
      + 'Antwort kann also dort stehen, wo wir nicht nachsehen konnten.',
  },

  evidence: {
    columns: ['Nr.', 'Was es sagt', 'Wort für Wort', 'Quelle', 'Art und Datum'],
    asQuoted: '(wie zitiert)', inPart: '(das Zitat belegt dies nur zum Teil)', noDate: 'kein Datum',
    sameText: (sites) => `Gleicher Text: ${sites}`,
    classes: {
      authority: 'amtliche Quelle', study: 'Studie', data: 'Register oder Datensatz',
      maker: 'Hersteller oder Betreiber', reference: 'Nachschlagewerk', press: 'Nachrichten',
      community: 'Kommentar oder Forum', shop: 'Geschäft',
      unknown: 'unbekannte Art von Website',
    },
  },

  list: {
    unnamed: (thing) => `Wir haben keine Quelle gefunden, die nennt, was gefragt war: ${thing}. Was folgt, handelt von `
      + 'Dingen, die wir uns nur angesehen haben. Es ist nicht die Liste.',
    heading: (n) => `Die Liste: ${n} ${n === 1 ? 'Eintrag' : 'Einträge'}`,
    name: 'Name', says: 'Was die Quellen sagen', origins: 'Unabhängige Quellen', gap: 'nicht gefunden', yes: 'ja',
    no: 'nein',
    more: 'Die Liste enthält, was wir gefunden haben. Es kann mehr geben.',
    found: (n, names) => `Gefunden haben wir ${n}: ${names}.`,
    noneFits: (names) => `Was wir gefunden haben, passt nach dem, was wir wissen, nicht zur Frage: ${names}.`,
    unfit: (n, names) => `Nicht mitgezählt ${n === 1 ? 'ist eines, das' : `sind ${n}, die`} nach dem, was wir wissen, `
      + `nicht zur Frage ${n === 1 ? 'passt' : 'passen'}: ${names}.`,
    notCounted: (n) => `Nicht mitgezählt, weil ${n === 1 ? 'es' : 'sie'} nach dem, was wir wissen, nicht zur Frage `
      + `${n === 1 ? 'passt' : 'passen'}:`,
    old: (condition, date) =>
      `nach dem, was wir wissen, nicht „${condition}“: Die letzte bekannte Änderung ist vom Stand ${date}.`,
    ended: (condition, state) => `nicht „${condition}“: ${state}.`,
    states: {
      archived: 'laut der eigenen Seite ist der Code archiviert, also ändert ihn niemand mehr',
      inactive: 'die eigenen Entwickler nennen es inaktiv', withdrawn: 'die neueste Version wurde zurückgezogen',
      deprecated: 'die eigenen Entwickler raten davon ab, es noch zu verwenden („deprecated“)',
    },
    endedShort: {
      archived: 'archiviert', inactive: 'nicht mehr aktiv', withdrawn: 'zurückgezogen', deprecated: 'abgekündigt',
    },
    stillListed: (names) => `Auf der Liste, aber von den eigenen Entwicklern aufgegeben: ${names}.`,
    limit: (condition, months) =>
      `Als „${condition}“ zählen wir, was sich in den letzten ${months} Monaten geändert hat.`,
    untold: (condition, names) => `Ob „${condition}“ zutrifft, konnten wir hier nicht herausfinden: ${names}.`,
  },

  asOf: (year, isPart) => ` (${isPart ? 'zum Teil ' : ''}Stand ${year})`,

  // The tools that AutoForge builds have the titles of roadmaps/deep-research.
  tools: {
    'Web search': 'Websuche', 'Page reader': 'Seitenleser', 'Your research base': 'die eigene Sammlung',
    'Search in Wikipedia': 'Suche in Wikipedia', 'Search in arXiv': 'Suche in arXiv',
    'Search in OpenAlex': 'Suche in OpenAlex', 'Search in Europe PMC': 'Suche in Europe PMC',
    'Search in Hacker News': 'Suche in Hacker News', 'Search in Stack Overflow': 'Suche in Stack Overflow',
    'Search in Our World in Data': 'Suche in Our World in Data',
    'Search for software on GitHub': 'Suche nach Software auf GitHub',
    'Search in the problem reports of GitHub': 'Suche in den Problemmeldungen auf GitHub',
    'Facts about a package on npm': 'Angaben zu einem Paket auf npm',
    'Facts about a package on PyPI': 'Angaben zu einem Paket auf PyPI',
    'Until when a version gets support': 'Bis wann eine Version unterstützt wird',
    'Check a DOI in Crossref': 'Prüfung einer DOI bei Crossref',
    'Look for a stored copy': 'Suche nach einer Archivkopie',
    'Find the day of a web page': 'Datum einer Webseite',
  },
  problems: [
    [/^could not be used: No search engine is set up\./,
      () => 'nicht benutzbar, weil keine Suchmaschine eingerichtet ist'],
    [/^rests until .*, after \d+ failures in a row$/, () => 'nicht gefragt, weil sie vorher mehrmals nicht geantwortet '
      + 'hatte'],
    [/^(?:rests until .*, after too many requests|got too many requests and rests until .*)$/,
      () => 'nicht weiter gefragt, weil es dort zu viele Anfragen waren'],
    [/^rests until .*, because it may be asked only (\d+) times a day$/,
      (n) => `nicht weiter gefragt, weil dort nur ${n} Anfragen am Tag erlaubt sind`],
    [/^did not answer in time$/, () => 'hat nicht rechtzeitig geantwortet'],
    [/^could not be used: No search engine answered/, () => 'hat nicht geantwortet'],
    [/^could not be used: .* is larger than /s, () => 'nicht benutzbar, weil die Antwort zu groß war'],
    // The messages of the tools are English and meant for whoever repairs them. The log of the run keeps them.
    [/^could not be used: /, () => 'war wegen eines Fehlers nicht benutzbar (Näheres steht im Protokoll)'],
    [/^could not be asked, because our question did not have the form that it needs$/,
      () => 'konnte nicht gefragt werden, weil unsere Frage nicht die Form hatte, die sie braucht'],
  ],

  made: {
    date: 'Datum', searches: 'Suchen', sources: 'Befragte Quellen', problems: 'Quellen mit Problemen', pages: 'Seiten',
    dropped: 'Weggelassene Aussagen', calls: 'Fragen an das Sprachmodell', who: 'Wer was geschrieben hat',
    none: 'keine',
    rounds: (n, rounds) => `${n} in ${rounds} ${rounds === 1 ? 'Runde' : 'Runden'}`,
    results: (n) => `${n} Treffer`,
    skipped: (n) => `${n} ${n === 1 ? 'Suche wurde' : 'Suchen wurden'} dort ausgelassen, weil nur wenige in kurzer `
      + 'Zeit erlaubt sind',
    built: (names) => `Die Werkzeuge für diese hat AutoForge gebaut: ${names}`,
    read: (n) => `${n} gelesen`,
    copies: (n) => `${n} ${n === 1 ? 'Kopie' : 'Kopien'} desselben Textes weggelassen`,
    failed: (n, reasons) => `${n} ${n === 1 ? 'war' : 'waren'} nicht lesbar: ${reasons}`,
    because: (reasons) => `weil ${reasons.join(' oder weil ')}`,
    used: (n, most) => `${n} von höchstens ${most}`,
    stages: { plan: 'zum Planen', read: 'zum Lesen', check: 'zum Prüfen', write: 'zum Schreiben' },
    by: (models) => `beantwortet von ${models}`,
    whoSays: 'Ein Sprachmodell hat die Sätze in den Seiten ausgewählt und die Aussagen formuliert. Die Zitate, Links '
      + 'und Daten hat das Programm selbst aus den Seiten kopiert und Zahlen, Daten und Namen damit verglichen. Wer '
      + 'sichergehen will, liest das Zitat neben einer Aussage.',
    suggested: 'Namen, die das Sprachmodell vorgeschlagen hat',
    states: {
      used: 'die Seite dazu wurde gelesen', 'not fitting': 'die Seite dazu sagt nichts, das zur Frage passt',
      'not read': 'gefunden, aber nicht mehr gelesen', 'nothing found': 'dazu wurde nichts gefunden',
      'not asked': 'keine Quelle konnte gefragt werden',
    },
  },

  notes: {
    webOff: 'Der Zugriff auf das Web ist in den Einstellungen ausgeschaltet. Darum wurde nur die eigene Sammlung '
      + 'durchsucht.',
    noModel: 'Das Sprachmodell gab zu keiner Seite eine brauchbare Antwort. Über die Frage selbst sagt das nichts. '
      + 'Bitte die Recherche neu starten oder in den Einstellungen ein anderes Modell wählen.',
  },

  stored: {
    withdrawn: 'zurückgezogen',
    'it fits none of the points we looked for': 'sie zu keinem der gesuchten Punkte passt',
    'the sentences it rests on do not exist': 'es die Sätze nicht gibt, auf denen sie beruht',
    'the page had said it already': 'die Seite es schon gesagt hatte',
    'the page had said enough already': 'die Seite schon genug gesagt hatte',
    'the page does not say it': 'die Seite es nicht sagt',
    'the quotation does not say it': 'das Zitat es nicht sagt',
    'the sentence speaks to a program that reads the page, not to a reader':
      'der Satz sich an ein Programm richtet, das die Seite liest, und nicht an Leser',
    'the page itself calls it wrong': 'die Seite selbst es falsch nennt',
    'it is about another thing than the one asked for': 'es um etwas anderes geht als das Gefragte',
    'the language model gave no usable answer for this page': 'das Sprachmodell gab zu dieser Seite keine brauchbare '
      + 'Antwort',
    'its text is no longer in the research base': 'ihr Text ist nicht mehr in der Sammlung',
    'web access is turned off': 'der Zugriff auf das Web ist ausgeschaltet',
    'it has hardly any text': 'sie hat kaum Text',
  },
};
