---
id: self-starting-things-start-off
title: Things that start by themselves stay off until a person switches them on
applies: [scheduling, webhooks, workflows, capabilities]
kinds: [workflow, capability, web]
severity: medium
source: review 2026-12-25, forge-security 7; fix results forge-security 7
---
## Mistake
Workflows made in the dashboard stayed off when they had a schedule or webhook. The same workflow arriving inside a plug-in took another path and was live on installation, without a notice. Its webhook could then start shell commands without sign-in.

## Rule
- Save anything with a schedule, webhook or event trigger switched off, whichever way it arrives: page, API, import, plug-in or build.
- Put this rule into the one function that stores workflows, not into each screen.
- Apply it again when an update adds the first automatic trigger to something that had none.
- Tell the person in the install message, log and page what is switched off, what would start it and how to switch it on.

## Counter-case
An owner who has switched something on has decided. That choice must survive updates, restarts and switching the plug-in off and on; otherwise a nightly job stops silently after an update. Workflows that only start by hand need no extra step.

## Check
- Given a plug-in with a scheduled workflow, when it is installed, then the workflow is off and the message says so.
- Given a workflow the owner switched on, when its plug-in is updated, then it is still on.
- Given a manual workflow, when an update adds a webhook, then it is off until the owner switches it on.
