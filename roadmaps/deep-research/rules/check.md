The function looks one thing up and returns one object:
- state: "found" (the source knows it), "missing" (the source does not know it), "withdrawn" (the source knows it, and it was taken back), "unclear" (this source cannot tell).
- "missing" is a strong claim: return it only when the source says that it does not know the thing. An answer that reports an error, or that lacks the part in which the answer stands, is no "missing" and no "unclear": throw a SourceError.
- title: plain text. url: its complete address. date: text "YYYY-MM-DD", or "YYYY-MM" or "YYYY" when the source knows no more.
- note: one short sentence for the reader, only where the facts below ask for it.
There are no other fields.
When the facts ask for a DOI, you may also import `import { findDoi } from '../lib/doi.js';` `findDoi(text)` returns the DOI in a text or an address, complete and decoded, or "" when there is none. It is tested: use what it returns as it is.
