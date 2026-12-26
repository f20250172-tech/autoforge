# Steps: how the design was decided

AutoForge grows websites in short steps, each built in a working copy and kept only when every check is green.

- `DECISIONS.md`: what must hold, with every number. It records the decisions of the design, of a trial with the
  weakest free model, and of two rounds of independent review.
- `INTERFACES.md`: the shapes between the parts of the code: stored fields, outputs, step keys, folders.

How the code works today is in `docs/ARCHITECTURE.md`, section "Steps". What the reviews found and what was changed
is in `docs/reviews/2026-12-25-independent-review.md`.
