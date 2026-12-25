# Lessons

A lesson is a short note about a mistake that was made in earlier software. It says what went wrong, what to do
instead, which honest person a too strict rule would hurt, and how to check both. AutoForge gives the lessons that fit
a build to the models that work on it, so that the same mistake is less likely to happen again.

## Where lessons come from

| From | How it gets there | Used |
| --- | --- | --- |
| AutoForge | Files in `knowledge/lessons/`, the result of reviews and test builds | At once |
| You | "Add a lesson" on the page **Lessons**, or `forge lessons add <file.md>` | At once |
| A program | Something that uses the token of the dashboard sends it to the route below | Only after you approve it |
| A build | A model proposes it after a build in which something went wrong | Only after you approve it |

Your decisions, your own lessons and the proposals are stored in AutoForge's database. An update of AutoForge does not
change them.

## What a build does with them

1. AutoForge compares your request with all lessons in use. This needs no model, and the same request always gets the
   same lessons.
2. A lesson has to fit. Your request must be about its main topic, or share several words with it. Some topics say
   enough by themselves, such as sign-in, WhatsApp or webhooks. Others belong to almost any software, such as customers,
   forms or files; then a second sign is needed: another topic of the lesson, or words in common. Everyday words such as
   "session", "file" or "remove" count only when the same sentence shows that they are meant technically.
3. At most 8 are chosen, those that fit best: shared topics count most, then how much harm the mistake does, then shared
   words. At most three lessons with the same main topic come first, so that others get a place too. Eight is a limit
   and not a target. A short request often gets two lessons, and a tool that converts units gets none.
4. Every website gets the lessons about protecting forms and about showing foreign text safely, even if your request
   does not mention them. There is one exception: your request says itself that nothing is typed there. It calls the
   page static, read-only or without forms, or says that nothing is entered, and it names no customers, orders, forms,
   sign-in or anything else that people do there. Such a page gets no lesson about forms at all. That a page "shows"
   something is no such statement.
5. Lessons are chosen twice. The specification is written with those that fit your request; the kind of software is not
   decided yet, except for a capability. When the specification is finished, lessons for that kind of software are
   chosen from it. They go to the models that write the files, the tests and the review, each getting those that concern
   its part. A prompt has little room, often for four or five lessons, and the last ones are left out. So the order
   matters: at most two lessons come first, the best ones about topics that your request clearly names, such as
   webhooks. Then come the two that every website gets, and then the others.

To see which lessons fit a request, and why, use "Try a request" on the page **Lessons**, or this command. It shows both
choices; the second one is only a preview, because a build makes it from the finished specification:

```sh
forge lessons match "A booking page for a hair salon with SMS reminders" --kind web
```

Lessons in use are also copied into the research base, collection `lessons`. They never take the place of what you saved
there: a search, a build and the list on the page **Research** leave them out. `forge research search "..." --collection
lessons` searches them. The answer to a research question about software can use at most two lessons that fit, beside
your sources and web pages and marked as lessons; they are dropped when the room is needed. A lesson that you switch off
or delete disappears from the research base.

## Proposals, and why they wait for you

When something provably went wrong in a build, AutoForge may ask a model what later builds should know. A build
proposes at most two lessons, and often none.

A proposal is not used until you approve it. Later builds follow a lesson, the model that wrote it can be wrong, and it
may have read text from the web. Read it before you decide:

- **Approve**: builds that it fits get it from now on.
- **Discard**: its text is deleted. Its title is kept, so that the report of a build can still name it. A later build
  can propose something similar again, and the same text sent again is the same proposal.

If the lesson has changed since your page was loaded, for example in another tab, nothing happens. The page says so and
shows the lesson as it is now.

The home page says when proposals are waiting. A lesson that no person has accepted yet is accepted in the dashboard in
a browser, or with `forge lessons approve` on the command line. A program that uses the token of the dashboard is refused,
and a lesson that it sends waits as a proposal, too. **This stops accidents and ordinary programs, not a hostile one.**
The token is your key: a program that has it and wants to deceive AutoForge can sign in like your browser. So give the
token only to programs that you trust.

A lesson with characters that nobody can see is refused, wherever it comes from. Such characters can hide an instruction
that a model reads and you do not.

## Settings

The switches are on the page **Lessons**. They are stored under the key `lessons.defaults`.

| Setting | At first | What it means |
| --- | --- | --- |
| `enabled` | on | Builds get lessons. When it is off, builds work without them and propose none |
| `proposeAfterBuilds` | on | Builds may propose lessons. This can use one more model request per build |
| `autoApprove` | off | Proposals are used at once, although nobody has read them. Leave this off if you are unsure |
| `maxPerBuild` | 8 | The most lessons a build gets, from 1 to 20. It has no switch; change it with the route below |

## Commands

| Command | What it does |
| --- | --- |
| `forge lessons` | Lists the lessons in use. `--proposed`, `--off` or `--all` shows others; `--tag` and `--kind` filter |
| `forge lessons show <id>` | Shows a whole lesson |
| `forge lessons match "<request>"` | Shows the lessons for the specification of this request, and why. With `--kind web`, `cli`, `capability` or `workflow` also those for files, tests and review. For an application the specification is written before its kind is known, so that first choice looks at every kind; for a capability the kind is certain from the start |
| `forge lessons add <file.md>` | Checks and adds a lesson that you wrote. Every problem in the file is named |
| `forge lessons approve <id>` | Uses a proposed lesson from now on |
| `forge lessons off <id>`, `on <id>` | Stops using a lesson, or uses it again |
| `forge lessons remove <id>` | Deletes the text of your own lesson or of a proposal. Lessons that come with AutoForge can only be switched off |
| `forge lessons export <id>` | Prints a lesson as Markdown |

All of them accept `--json`.

## Routes of the dashboard

They follow the rules in [API.md](API.md) for signing in and for errors.

| Method + path | Body → response |
| --- | --- |
| `GET /api/lessons?status=&tag=&kind=&q=` | → `{ lessons, counts: { proposed, active, off }, skipped, settings }`. Several values are separated by commas. Proposals are listed whole, other lessons without their text. Each has `status`, `origin`, `accepted` (a person has accepted it) and `hash` (of its text) |
| `GET /api/lessons/:id` | → `{ lesson }`, whole, with `status`, `origin`, `accepted`, `hash` and `markdown` |
| `POST /api/lessons` | `{ markdown }` → `{ lesson }`. From the dashboard in a browser it is in use at once; from a program it is stored as a proposal. Problems are listed in `error.details.errors` |
| `POST /api/lessons/:id/status` | `{ status: "active" \| "off", shownHash?, shownStatus? }` → `{ lesson }`. Switching a lesson that no person has accepted to `active` is refused with 403 unless it comes from the dashboard in a browser. 409 when the lesson no longer has the text (`shownHash`, its `hash`) or the status that was shown; the browser has to send both |
| `DELETE /api/lessons/:id?shownHash=&shownStatus=` | → `{ ok: true }`; 409 for a lesson that comes with AutoForge, and when the lesson is not what was shown |
| `POST /api/lessons/match` | `{ text, kind? }` → `{ enabled, matches: [{ id, title, severity, tags, score, why }] }` |
| `PUT /api/lessons/settings` | `{ value }` → `{ key, value }`. What `value` leaves out stays as it is. Switching on `autoApprove` needs the browser too |

## Writing one

The format, the topics and an example are in [knowledge/lessons/README.md](../knowledge/lessons/README.md). The form on
the page **Lessons** starts with an empty example. Three things make a lesson useful:

- One insight, written as a general rule, with one concrete example.
- Topics that a request for such software would mention, the main one first. They decide which builds see the lesson.
- A counter-case. A rule without one often locks out somebody honest.

## When a lesson is missing

A lesson that is damaged is left out, and AutoForge starts without it. The page **Lessons**, `forge lessons` and the
log name the file or entry and the problem. Without the folder `knowledge/lessons`, only your own lessons are used.

## What lessons cannot do

Lessons are advice for models, not a guarantee. A model can overlook or misunderstand one, a lesson can miss a build
that needed it, and a build that got a lesson has not proved that it follows it. What proves something about finished
software are the checks that run during the build: its tests, its start, and the other checks in its report. Read that
report, and look at software yourself before you give it to customers.
