---
id: listed-models-may-be-gone
title: A model in the provider's list may be retired, so test it and rest it when it says so
applies: [model-routing]
kinds: [any]
severity: medium
source: live build with free models, finding 2
---
## Mistake
A provider's model list still named a model that answered every request with "no longer available to new users". It stood second in the chain, so one build asked it 12 times. The error was treated like a short disturbance, and the model came back into the chain each time.

## Rule
- When a provider is added, send each model you want to use one tiny request and keep only those that answer.
- Sort errors by meaning: retired or not allowed rests the model for a day, overloaded rests it briefly, a wrong key stops the provider.
- Take model names from the provider's current list and from settings. Never write them into code as the only choice.
- Show the owner which models are resting, why and until when.
- Probe a resting model once after its time is up, instead of removing it forever.

## Counter-case
A model that failed once through a time-out or an empty allowance is not retired; removing it for a day would leave the owner without the best model. If a probe fails because the network is down, save the provider and say that it is untested.

## Check
- Given a model that answers "no longer available", when a build makes 12 calls, then that model is asked once.
- Given a model that answers "overloaded", when a minute has passed, then it is used again.
- Given no network while a provider is saved, when the probe fails, then the settings are kept and marked untested.
