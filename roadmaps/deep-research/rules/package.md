The function is asked for one package of software, by its name and sometimes a version, and says in whole sentences what the source knows about it. It returns `{ results: [packageResult({ ... })] }`, or `{ results: [] }` when the source does not have the package.

You may also import `findJson` and `partIn` from '../lib/http.js', and `import { packageAsked, findVersion, codeAddress, packageResult } from '../lib/package.js';`. When the facts name more functions of that file, import them too. They are tested: use what they return as it is.
- `packageAsked(query)` returns `{ name, version }`: the name as it was written, and the version, or "" when none was asked for.
- `await findJson(url)` is `getJson` for a thing that has an address of its own. It returns null when the source says that it does not have this thing: then, and only then, the function returns `{ results: [] }`.
- `partIn(answer, 'a.b')` returns the object at `answer.a.b`, and throws a SourceError when it is not there. Take with it every object without which the answer says nothing.
- `findVersion(versions, wanted)` returns the one of the array `versions` that is meant by `wanted` ("19" means "19.0.0"), or "" when there is none, and also when `wanted` is "". With "" go on as always: `packageResult` says that there is no such version, and tells about the newest one.
- `codeAddress(repository)` returns the address at which a person can read the source code. It takes what the source has for it as it is: an object with `url`, a text in any of the forms that git and npm know, or nothing. It returns "" when there is no such address. So take nothing off and put nothing in front yourself.
- `packageResult(known)` makes the whole result: title, id, kind, date, url, warning, and the text with all its sentences. It sorts the versions, leaves out the trial versions, turns times into days, cleans texts, and leaves out what is null, undefined or "". So write no sentence, no sorting and no day yourself. Give it an object with exactly these fields:

| field | what it is |
|---|---|
| source | the name of the source, as the facts write it |
| name | the name as the answer writes it, not as it was asked for |
| wanted | `version` of `packageAsked(query)` |
| found | what `findVersion` returned for it |
| newest | the newest version; the facts say where it stands |
| versions | array of all versions that there are |
| times | object with the time of each version, whole and as the source writes it: `{ "2.1.0": "2021-05-04T08:00:00.000Z" }`; undefined for a version whose time is not known |
| first | the time when the package was first published, only if the source has one of its own |
| licence | text, always that of the newest version; the facts say where it stands or which function finds it |
| program, range | what the newest version runs on, also when another one was asked for, such as "Python", and which versions of it, such as ">=3.9" |
| address | what `codeAddress` returned, or the function that the facts name for it |
| description | text of the source, whole: `packageResult` shortens it |
| keywords | the words that the makers gave the package, whole and as the answer holds them: an array, one text, or nothing. `packageResult` takes them apart and chooses |
| warning | one sentence, only when the facts have one for VERSION |
| url | the page of the package; the facts say its form |

In the facts, NAME is `name`, and VERSION is the version that the result is about: `found`, or `newest` when `found` is "".
