# Roadmaps and kits

A **roadmap** is a list of small programs that AutoForge builds for itself, one after the other. The roadmap
`deep-research` holds tools that ask free sources: Wikipedia, OpenAlex, Crossref. The research bot uses those that are
installed.

A **kit** is everything about one of these programs except its code: what it is for, what the source's interface looks
like, and recorded answers of the source with the right result for each. A model writes the missing file, usually 40 to
100 lines. The recorded answers decide whether it is right, and only then it is installed as a capability.

This page is for you if you want to add a source.

## Use a roadmap

```sh
forge roadmap list
forge roadmap status deep-research
forge roadmap build deep-research wikipedia-search --wait   # one tool, now
forge roadmap start deep-research                           # all that are missing, one after the other
forge roadmap stop deep-research
forge roadmap retry deep-research wikipedia-search          # after its attempts are used up
```

## The files

```
roadmaps/<roadmap>/
  roadmap.json          name, order, number of attempts
  base/                 files that every program gets: entry, helpers, tests. No model may change them
  rules/common.md       what a model has to know for every program
  rules/<form>.md       what it has to know for this form of program (search, check, package, support, date)
  <item>/item.json      one kit: manifest, specification, plan, facts about the source
  <item>/recorded.json  answers of the source, with the right results. The model may see what it got wrong here
  <item>/held-back.json other answers. No model ever sees them
test/fixtures/kits/<item>/right.js, broken-*.js      programs that prove the kit
```

`roadmap.json`:

| Field | Meaning |
| --- | --- |
| `name` | The name of the folder |
| `title`, `description` | What people read |
| `maxAttempts`, `retryAfterHours` | How often an item is tried, and the pause between two attempts |
| `items` | The kits, in the order in which they are built. Put the most useful first |

List an item only when its folder is complete: a test refuses a list that differs from the folders.

## How a program is checked

1. The program is written and tested against `recorded.json`. When something is wrong, the model is told the input, the
   field, the right value and the value it returned, and may repair it.
2. When everything passes, it is measured with `held-back.json`. A failure there names only the field and the kind of
   mistake, such as "it still holds tags or entities". It never contains a value, an address or the number of the case.
   After two repairs that did not help, the build ends and nothing is installed.
3. A second model reads the code and makes remarks. They stand in the report, but they change and block nothing.
4. The tool is installed, and the installation runs `recorded.json` once more.

The second set exists because a weak model may write a program that knows the first set by heart. So whatever is asked
in `held-back.json` may stand nowhere else in the kit.

## Add a source in seven steps

### 1. Look at the source

Read its documentation and its terms. It has to be free, work without a key, and allow programs. Note the hosts, the
shortest pause between two requests, and the limit for a day.

Then ask it a few real questions and save the answers. Look above all for the odd ones: nothing found, a field that is
missing or `null`, tags or `&amp;` in a title, an error, a "please wait".

### 2. Write `item.json`

The easiest way is to copy the one of `wikipedia-search` (for a search) or `crossref-check` (for a check).

| Field | Meaning |
| --- | --- |
| `form` | Which file in `rules/` belongs to it, see the next table |
| `manifest` | The `capability.json` of the finished tool |
| `spec`, `plan` | Specification and plan of the build. They are fixed, so no model has to invent them |
| `facts` | What the source's interface is, at most 2,500 characters |

| Form | For | Role |
| --- | --- | --- |
| `search` | A source that is asked with words | `research.search` |
| `package` | A register of software that is asked for one package by its name | `research.search` |
| `support` | A list that says until when the versions of a product get support | `research.search` |
| `check` | A source that says whether one thing exists and is right | `research.check` |
| `date` | A tool without a source: it reads a page that is given to it and finds its day | `research.date` |

In the manifest, `entry` is `index.js`, and there is exactly one tool. The plan has the file
`src/<name of the tool>.js`. The tool says what it offers:

```json
"offers": {
  "role": "research.search",
  "goodFor": ["science", "medicine"],
  "asks": "few words",
  "hosts": ["api.example.org"],
  "limits": { "pauseMs": 1000, "perDay": 100 },
  "contract": "recorded/cases.json"
}
```

`asks` says how a tool with the role `research.search` wants to be asked: `"words"` (when it is left out) for a source
that sorts what fits best, `"few words"` for one that finds only what contains every word, and `"name"` for a register
that knows one thing by its name. `hosts` are the only ones that the tool can reach. Tools that ask the same host share
its pause, so `pauseMs` must cover all requests of one call. The roles and the fields for `goodFor` are in
`src/capabilities/roles.js`. Texts of `inputSchema` get a `maxLength`, numbers a `minimum` and a `maximum`.

### 3. Write the facts

They are all that the model knows about the source. Write down:

- the address and every parameter, in a table, with fixed values as they are;
- a short example of an answer, with **made** values, so that nobody can copy a right result from it;
- which field of the result comes from which field of the answer, one line each;
- which fields can be missing or `null`, and what to do then;
- how the source says "nothing found", and how it reports an error inside an answer.

Do not write the solution. When a model gets something wrong, first ask whether the facts say it clearly.

### 4. Write the cases

Both files have the same form:

```json
{
  "cases": [
    {
      "name": "two hits, one without a day",
      "note": "real answer, shortened",
      "input": { "query": "tide mills", "limit": 2 },
      "exchanges": [
        {
          "request": {
            "url": "https://api.example.org/find",
            "query": { "words": "tide mills", "max": 2, "fields": { "$set": "id,title,day" } },
            "optional": ["page"]
          },
          "response": { "body": { "found": [] } }
        }
      ],
      "expect": { "results": [] }
    }
  ]
}
```

| Part | Meaning |
| --- | --- |
| `name` | What is special about the case. Everybody may read it, except in `held-back.json` |
| `note` | Where the answer comes from: real, shortened, or made in the real form |
| `query` | Every parameter that has to be sent. The order does not matter |
| `{ "$set": "a,b" }` | These names, joined with commas, in any order |
| `optional` | Parameters that may be sent or left out |
| `response` | `body`, and when needed `status` and `headers` |
| `times` | How often this request may be made, for a server that fails and then answers |
| `expect` | The result. `{ "$any": "text" }` in it stands for any text that is not empty |
| `expectError` | Instead of `expect`: `"SourceError"` or `"RateLimited"` |

Each set needs at least five cases with different inputs, and these must be among them:

- an **error inside a good answer** (HTTP status 200): `SourceError`;
- a **good answer without its list**: `SourceError`;
- a thing in the list that **lacks a field** or has `null` in it: a result without that field;
- **nothing found**, as the source really says it;
- **special characters** in the input: `&`, `+`, `#`, `%`, a space, a letter with an accent.

A test looks for the first two; the others are up to you. The first two also matter most: a tool that answers "nothing
found" when the source was broken makes the bot report something that is not true.

A tool of the form `date` asks no source, so its cases have `"exchanges": []`, and other things can go wrong. For it the
test looks for these three in each set:

- a page **without any day**: the answer is `{ "date": null }`, never a guess;
- a page whose **data for search engines cannot be read**;
- a page with **tags that are only text**: in a comment, in a script or a title, and in an attribute.

What a new form needs is written in `test/unit/builder/kits.test.js` (`needsOf`).

Every fact needs a case in both sets. What only the hidden set asks for cannot be repaired, and what only the visible
set asks for can be learnt by heart.

Three rules for the content:

- The text of a hidden input may stand nowhere else in the kit.
- No personal data that is not needed. Replace user names, e-mail addresses and pictures of private persons by made
  ones. The authors of a published paper may stay when the result needs them.
- Shorten long answers, but keep fields that a program could confuse with the right one.

### 5. Write the programs that prove the kit

`test/fixtures/kits/<item>/right.js` is a right solution. `broken-<what>.js` are at least five programs with one mistake
each, the kind that a weak model makes: the words are not escaped, the limit is ignored, a wrong field, an error
returned as "nothing found", a missing field that ends the program. Then run:

```sh
node test/helpers/kits.js deep-research/<item>                 # all programs, and one that knows the answers by heart
node test/helpers/kits.js deep-research/<item> my-file.js -v   # one program, with everything a model would be told
```

`ok` means: `right` passes both sets, and every other program is caught. `0 hidden` next to a broken program is a
warning: only the visible set catches this mistake. Read the messages with `-v` as if you were the model. Do they say
what is wrong?

### 6. Put it on the list and run the tests

Add the item to `items` in `roadmap.json`, then:

```sh
npm run typecheck:roadmaps
node --test test/unit/builder/kits.test.js test/integration/kit-programs.test.js
```

The tests find the new kit by themselves. They also check that no message about a hidden case gives anything away.

### 7. Let a model build it

```sh
forge roadmap build deep-research <item> --wait
```

Read the code in the project folder, even when the build succeeded. If you find a mistake that no case has caught, add a
case for it to both sets, and a broken program that makes this mistake.

When the source cannot be reached from where you work, say so in the `note` of every case, and ask it as soon as you
can.

## Make a kit better

When the bot shows that a tool is wrong or weak, correct the kit and not the program: a case that shows the fault, a
broken program that has it, the facts if they led the model there. Then raise `version` in `item.json`. Everybody who
has the tool sees in `forge roadmap status` that a better one can be built, and `forge roadmap start` builds it. The old
tool stays in use until the new one is installed in its place; `forge cap rollback <name>` leads back to it.

Without a higher version the change only reaches people who do not have the tool yet. A tool that a person installed or
changed is never replaced by a build.

## What the base does already

The rules tell the model to use these functions and to write nothing of the kind itself:

| Function | From | What it does |
| --- | --- | --- |
| `getJson(url)`, `getText(url)`, `postJson(url, body)` | `lib/http.js` | One request, with time limit, size limit and two more tries. HTTP errors become `SourceError`, "please wait" becomes `RateLimited` |
| `listIn(answer, 'a.b')`, `partIn(answer, 'a.b')` | `lib/http.js` | The list or the object at that place, or a `SourceError` when there is none |
| `findJson(url)` | `lib/http.js` | `getJson` for one thing that has its own address: `null` when the source says in JSON that it does not have it (404) |
| `packageAsked(text)`, `findVersion(versions, wanted)` | `lib/package.js` | Name and version in "fastify 5.0", and which published version is meant by it |
| `codeAddress(repository)` | `lib/package.js` | The address of the source code, from any form in which npm and git write it, or "" |
| `codeAddressAmong(links)` | `lib/package.js` | The same, from the links of a package: "Source" and "GitHub: repo" lead to the code, "CI: GitHub" does not |
| `licenceOf(info)` | `lib/package.js` | The licence of a package on PyPI, from the first of its three places that names one |
| `shortText(text)` | `lib/package.js` | A description as plain text, and what is longer than 500 characters ends after a whole word with "…" |
| `packageResult(known)` | `lib/package.js` | The whole result about a package, with all its sentences |
| `productAsked(query, products)`, `findRelease(releases, version)` | `lib/support.js` | The product and the version in "Windows Server 2019": the longest name wins, and "20.11.1" is one of "20" |
| `supportResult(known)` | `lib/support.js` | The whole result about the support of a version, with all its sentences |
| `plainWords(query)` | `lib/words.js` | The words for a search in which `:`, `-` and `NOT` are commands |
| `withoutUsers(markdown)` | `lib/mentions.js` | A text from GitHub with `@user` for each name of a user; code stays as it is |
| `readPage(html)`, `dayInData(data, field, url)` | `lib/page.js` | What a page says about itself, and the day of this page in it, not that of a picture or a comment |
| `dayOf(value)`, `onlyDay(values)`, `dayInAddress(url)` | `lib/day.js` | The day in a value or an address, and the one on which all values agree |
| `textOf(value)` | `lib/html.js` | Plain text: no tags, entities decoded |
| `kindOfWork(type)` | `lib/kind.js` | The type of a scientific work as a kind that the bot knows, or `""` |
| `findDoi(text)` | `lib/doi.js` | The DOI in a text or an address, or `""` |
| `parseXml(text)`, `all(node, name)`, `textIn(node, name)` | `lib/xml.js` | For sources that answer with XML |

`lib/result.js` checks what the program returns, removes empty fields, shortens long texts and never passes on more
results than were asked for.

When you change a file in `base/` or `rules/`, every kit of the roadmap changes. Run the tests of step 6, and
all `test/unit/builder/kit-*.test.js`. A new form needs `rules/<form>.md`, a row in the table of step 2, and an entry in
`lib/result.js` when it is for a new role. A new file in `base/lib/` that a program may use has to stand in
`base/test/foundation/source-rules.test.js`.

When a model fails twice at the same place of a kit, look at that place first. Either the facts can be read in two ways,
and then they need other words, or it is work that every program of this form does, and then it belongs into the base.
