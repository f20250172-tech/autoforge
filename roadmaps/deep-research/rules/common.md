You write one file: the function of a research tool. Everything around it exists and is tested: index.js gives your function a complete input (left out values have their default), checks what you return, and removes fields that are undefined, null, "" or []. So set every field of a result and never test whether it is empty.

What you may import, and nothing else:
- `import { getJson, getText, postJson, listIn, SourceError } from '../lib/http.js';` `await getJson(url)` returns the parsed answer. Time limit, second and third try, HTTP errors, answers that are no JSON and "wait" (429) are done inside. Those errors must leave your function: write no try/catch and no loop around a request.
- `listIn(answer, 'a.b')` returns the list that stands at `answer.a.b`. When the answer has no such list, it throws a SourceError.
- `import { textOf } from '../lib/html.js';` `textOf(value)` returns plain text: tags gone, entities such as &amp; decoded, "" for null or undefined. Use it for every title and every text of the source.
- `import { parseXml, all, textIn } from '../lib/xml.js';` only for sources that answer with XML. `parseXml(await getText(url))` returns the document. `all(node, 'name')` returns an array of all elements of that name inside `node`, at any depth, and `[]` when there is none. `textIn(node, 'name')` returns the plain text of the first one, decoded already, or "". An attribute stands in `node.attributes`. A name is written as in the answer, with its prefix: 'x:shelf'. For `<shop><book no="7"><name>Moss &amp; Stone</name></book></shop>`:
  `const shop = parseXml(await getText(url)); all(shop, 'book').map((book) => ({ title: textIn(book, 'name'), id: book.attributes.no }))` gives `[{ title: 'Moss & Stone', id: '7' }]`.
  `all` gives `[]` also when the answer is not what you asked for. So when it is empty, look for what the facts say about "nothing found", and throw a SourceError when the answer does not say that.

An answer that is not understood is an error, never a result:
- "Nothing found" may only be returned when the source says so: its list is there, and it is empty. An answer that reports an error, or in which the list is missing, says nothing about that, also when its HTTP status is 200.
- So take the list of what was found with `listIn`, and never write `?? []` or `|| []` after it.
- A single thing in that list can lack a field, or have null in it. That is no error: read such fields with `?.` and leave out what is not there.

How to build an address and read the answer, here for a source that has nothing to do with yours:
```js
const url = new URL('https://books.example/find');
url.searchParams.set('words', query);          // escapes the words, so never use encodeURIComponent here
url.searchParams.set('max', String(limit));
const answer = await getJson(url);
if (answer.problem) throw new SourceError(`Books: ${answer.problem}`);   // an error inside an answer
const books = listIn(answer, 'found.books');                             // throws when it is not there
```
Send only the parameters that the facts name. Read everything from the answer: a value of an example is never part of the code. The file has no test data, no console output and no code that runs on import.
