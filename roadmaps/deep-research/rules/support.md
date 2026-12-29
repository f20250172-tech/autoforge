The function is asked for one product (a language, a database, a system, a device) by its name and mostly a version, and says in whole sentences until when that version gets support. It returns `{ results: [supportResult({ ... })] }`, or `{ results: [] }` when the source does not know the product.

You may also import `getJson`, `listIn` and `partIn` from '../lib/http.js', and `import { productAsked, findRelease, supportResult } from '../lib/support.js';`. They are tested: use what they return as it is.
- `listIn(answer, 'a.b')` returns the array at `answer.a.b`, and `partIn(answer, 'a.b')` the object there. Both throw a SourceError when it is not there: take with them the list or object without which an answer says nothing.
- `productAsked(query, products)` finds the product at the beginning of the query. `products` is an array of `{ id, names }`, one for each product that the source knows: `id` is what the source calls it in an address, `names` an array of every other way to write it. It returns `{ id, version }`, where `version` is what stands behind the name, or null when the source does not know the product: then, and only then, the function returns `{ results: [] }`.
- `findRelease(releases, version)` returns the one of the array `releases` that is meant by that `version`, or undefined. An undefined one is no error: pass it on.
- `supportResult(known)` makes the whole result: title, id, kind, date, url, and the text with all its sentences. It compares, sorts and cuts everything itself, and leaves out what is null or undefined. So write no sentence, no sorting and no day yourself. Give it an object with exactly these fields:

| field | what it is |
|---|---|
| source | the name of the source, as the facts write it |
| product | the name of the product for people |
| wanted | `version` of what `productAsked` returned |
| release | what `findRelease` returned |
| releases | the array of all versions, also given to `findRelease`, each in the form below |
| activeName, extendedName | what the source calls the active and the extended support of this product |
| changed | the time at which the source last changed what it says about the product |
| url | the page of the product for people |

Each entry of `releases` is an object with these fields:

| field | what it is |
|---|---|
| version | the short name of the version |
| label | the version as the source shows it |
| codename, released | the codename, and the day on which the version came out |
| isLts, ltsFrom | whether it has long-term support now, and the day on which that begins |
| active | the end of the active support: `{ isOver, day }` |
| life | the end of its life, when nobody gets support any more without paying: `{ isOver, day }` |
| extended | the end of the extended support: `{ isOver, day }` |
| sale | the end of its sale: `{ isOver, day }` |
| newest, newestDay | the last release of this version, and its day |

`isOver` is true, false, null or undefined, and `day` a day, null or undefined, exactly as the answer has them. Never work out one from the other.
