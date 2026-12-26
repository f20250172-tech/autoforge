# Staged builds: design drafts

Three independent drafts for one question: how does AutoForge write larger software by itself, in short steps that
are each checked before the next? They are working papers, not decisions. The design that is built will be described
in `docs/ARCHITECTURE.md`; these drafts are then removed.

- `weak-model.md`: what a weak free model can be trusted with at each step.
- `codebase-fit.md`: the smallest change to the present builder.
- `verification.md`: what must be checked so that "verified" stays true for a larger project.
