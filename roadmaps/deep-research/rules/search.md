The function returns `{ results: [ ... ] }`, in the order of the source, and `{ results: [] }` only when the list of the source is empty. One result:
- title: plain text. url: the complete address where a person can read it.
- snippet: the short text that the source itself shows for a hit. Leave it out when the source has none; index.js then takes the beginning of `text`.
- text: the whole abstract or content, when the source sends it.
- date: text "YYYY-MM-DD", or "YYYY-MM" or "YYYY" when the source knows no more.
- kind: one of the words that the facts below name. id: its number or name in the source, as text. authors: array of names.
- warning: one sentence, only when the reader must be careful with it.
There are no other fields. Only title, url and what the facts below name are expected.
When the facts ask for `kindOfWork`, you may also import `import { kindOfWork } from '../lib/kind.js';` `kindOfWork(type)` turns what a catalogue of scientific works calls a work into the kind, and returns "" for what has none. It is tested: use what it returns as it is.
