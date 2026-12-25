---
id: checks-must-survive-other-content
title: Tests of a template must check behaviour, not the sample content it came with
applies: [testing, verification]
kinds: [any]
severity: high
source: live build with free models, finding 3
---
## Mistake
A website template came with a sample business, and its own tests looked for that business's name, products and prices. As soon as an owner's real details were filled in, the tests failed. The tool took the customised website for broken and put the sample content back, so every real customer got the wrong website.

## Rule
- In tests, read expected names, prices and texts from the project's configuration, or give the test its own fixed configuration.
- Test behaviour: "the configured name is in the title", not "the title is Sample Shop".
- Run the template's tests with at least three very different configurations, including long names, other languages and empty optional parts.
- When customised content fails a check, report the failing check. Never replace the owner's content with the sample.

## Counter-case
Checks of the owner's content are still needed: an invalid price or a missing name must be reported. And no sample text may remain on a finished site, so one test should look for left-over sample names, unless the owner really uses that word.

## Check
- Given a bakery, a law office and a repair shop as configuration, when the template's tests run, then all pass for each.
- Given a configuration without the optional opening hours, when the tests run, then they pass and the page shows no empty section.
- Given a configuration with an invalid price, when it is checked, then the message names the field and the content is kept.
