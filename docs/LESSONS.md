# Lessons

A lesson is a short note about a mistake that was made in earlier software. It says what went wrong, what to do
instead, which honest person a too strict rule would hurt, and how to check both. AutoForge gives the lessons that fit
a build to the models that work on it, so that the same mistake is less likely to happen again.

## Where lessons come from

| From | How it gets there | Used |
| --- | --- | --- |
| AutoForge | Files in `knowledge/lessons/`, the result of reviews and test builds | At once |
| You | "Add a lesson" on the page **Lessons**, or `forge lessons add <file.md>` | At once |
| A build | A model proposes it after a build in which something went wrong | Only after you approve it |

Your decisions, your own lessons and the proposals are stored in AutoForge's database. An update of AutoForge does not
change them.

## What a build does with them

1. AutoForge compares your request with all lessons in use. This needs no model, and the same request always gets the
   same lessons.
2. The best ones, at most 8, are chosen. What counts most is a shared topic, such as sign-in or e-mail; a rare topic
   counts more than a common one. How much harm a mistake does comes next, then shared words. At most three lessons
   with the same main topic come first, so that others get a place too.
3. A website that people type something into always gets the lessons about protecting forms and about showing foreign
   text safely, even if your request does not mention them.
4. The models that write the specification, the files, the tests and the review get the lessons that concern their
   part. A prompt has little room, so it can hold fewer lessons than were chosen.

To see what a request would get, and why, use "Try a request" on the page **Lessons**, or:

```sh
forge lessons match "A booking page for a hair salon with SMS reminders" --kind web
```

Lessons in use are also copied into the research base, collection `lessons`. `forge research search` and the research
steps of workflows find them there. A lesson that you switch off or delete disappears from it. If you delete a copy on
the page **Research**, it comes back; switch the lesson itself off instead.

## Proposals, and why they wait for you

When something provably went wrong in a build, AutoForge may ask a model what later builds should know. A build
proposes at most two lessons, and often none.

A proposal is not used until you approve it. Later builds follow a lesson, the model that wrote it can be wrong, and it
may have read text from the web. Read it before you decide:

- **Approve**: builds that it fits get it from now on.
- **Discard**: it is deleted. A later build can propose something similar again.

The home page says when proposals are waiting. A program that uses the token of the dashboard cannot approve a
proposal; that needs the dashboard in a browser, or `forge lessons approve` on the command line.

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
| `forge lessons match "<request>"` | Shows what a build of this request would get, and why. Add `--kind web`, `cli`, `capability` or `workflow` |
| `forge lessons add <file.md>` | Checks and adds a lesson that you wrote. Every problem in the file is named |
| `forge lessons approve <id>` | Uses a proposed lesson from now on |
| `forge lessons off <id>`, `on <id>` | Stops using a lesson, or uses it again |
| `forge lessons remove <id>` | Deletes your own lesson or a proposal. Lessons that come with AutoForge can only be switched off |
| `forge lessons export <id>` | Prints a lesson as Markdown |

All of them accept `--json`.

## Routes of the dashboard

They follow the rules in [API.md](API.md) for signing in and for errors.

| Method + path | Body → response |
| --- | --- |
| `GET /api/lessons?status=&tag=&kind=&q=` | → `{ lessons, counts: { proposed, active, off }, skipped, settings }`. Several values are separated by commas. Proposals are listed whole, other lessons without their text |
| `GET /api/lessons/:id` | → `{ lesson }`, whole, with `status`, `origin` and `markdown` |
| `POST /api/lessons` | `{ markdown }` → `{ lesson }`. Problems are listed in `error.details.errors` |
| `POST /api/lessons/:id/status` | `{ status: "active" \| "off" }` → `{ lesson }`. Switching a lesson from a build to `active` is refused with 403 unless it comes from the dashboard in a browser |
| `DELETE /api/lessons/:id` | → `{ ok: true }`; 409 for a lesson that comes with AutoForge |
| `POST /api/lessons/match` | `{ text, kind? }` → `{ enabled, matches: [{ id, title, severity, tags, score, why }] }` |
| `PUT /api/lessons/settings` | `{ value }` → `{ key, value }`. What `value` leaves out stays as it is. Switching on `autoApprove` needs the browser too |

## Writing one

The format, the topics and an example are in [knowledge/lessons/README.md](../knowledge/lessons/README.md). The form on
the page **Lessons** starts with an empty example. Three things make a lesson useful:

- One insight, written as a general rule, with one concrete example.
- Topics that a request for such software would mention. They decide which builds see the lesson.
- A counter-case. A rule without one often locks out somebody honest.

## When a lesson is missing

A lesson that is damaged is left out, and AutoForge starts without it. The page **Lessons**, `forge lessons` and the
log name the file or entry and the problem. Without the folder `knowledge/lessons`, only your own lessons are used.

## What lessons cannot do

Lessons are advice for models, not a guarantee. A model can overlook or misunderstand one, a lesson can miss a build
that needed it, and a build that got a lesson has not proved that it follows it. What proves something about finished
software are the checks that run during the build: its tests, its start, and the other checks in its report. Read that
report, and look at software yourself before you give it to customers.
