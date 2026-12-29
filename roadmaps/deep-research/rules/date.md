The function gets a web page that somebody else has already opened, and finds the day on which it was published or last changed. It is `{ url, html }` → `{ date, from }`: url is the address of the page, html its source text.

This function asks no source. So everything above about requests, lists and SourceError does not apply here: import nothing from '../lib/http.js', write no `async` and no `await`, and throw no error. A page without a day is an ordinary page, and the answer for it is `{ date: null }`.

You may import these, and they are tested. They bear every kind of broken page, so write no try/catch, and never search in `html` yourself:
- `import { readPage, dayInData } from '../lib/page.js';`
  `readPage(html)` returns `{ data, meta, times }`:
  - `data`: the data for search engines (JSON-LD). Only `dayInData` needs to look into it.
  - `meta`: an object, name of the meta tag in small letters → its content. A tag that the page does not have is undefined.
  - `times`: an array of `{ value, means }`, the marked times of the page itself. `means` is "published", "changed" or "" (the page does not say what it is the time of).
  `dayInData(data, field, url)` returns the day that `data` gives for the page at this address in the field of that name, or "".
- `import { dayOf, onlyDay, dayInAddress } from '../lib/day.js';`
  `dayOf(value)` returns the day in a text as "YYYY-MM-DD" ("YYYY-MM" or "YYYY" when no more is known), or "" when there is none, when it can be read in two ways, when it lies in the future, and for undefined.
  `onlyDay(values)` takes an array of such texts and returns the day of all that have one, or "" when they have different ones, and when none has any.
  `dayInAddress(url)` returns the day in the address of a page, or "".
What these functions return can be compared with `<`, `>` and `===`. Never compare anything else.

A wrong day is worse than none: the reader takes an old page for a new one. When the page names several days and does not say which one is its own, that place gives no day, and the next place is asked.
- date: what one of these functions returned, or null.
- from: one sentence that says what the day is and where it stands, word for word as the facts below give it. It is left out when date is null.
There are no other fields.
