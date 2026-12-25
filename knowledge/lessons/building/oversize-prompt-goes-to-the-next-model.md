---
id: oversize-prompt-goes-to-the-next-model
title: A refusal for size is about this one prompt, so try the next model and do not fail the job
applies: [model-routing]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-correctness 5
---
## Mistake
A chain of models began with a free model that has a small request limit. When a prompt exceeded it, the "request too large" error ended the whole unattended job, although the second model in the chain could have taken the prompt easily. The code treated the refusal as a fault of the request instead of a limit of one model.

## Rule
- On a size error, ask the next model in the chain with the same prompt. Do not pause the first model: it still serves small prompts.
- Do not ask the refusing model again within the same request.
- Report "too large" only when every usable model refused for size. If another model is merely cooling down, wait for it.
- Recognise size errors by status 413, error code and wording, because providers state them differently.
- Keep prompts small: send the files a step needs, not the whole project.

## Counter-case
If the only larger model costs money or sends data to a provider the owner did not choose, do not switch silently. Stay inside the chain the owner configured, and name the limit when nothing in it fits.

## Check
- Given a small and a large model, when a prompt exceeds the small limit, then the large model answers and the job continues.
- Given that refusal, when a small prompt follows, then the small model is asked first again.
- Given that every model refuses for size, when the step ends, then the message names the size as the cause.
