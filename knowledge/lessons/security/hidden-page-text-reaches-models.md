---
id: hidden-page-text-reaches-models
title: A model reads page text that no visitor can see
applies: [web-content, model-output]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-security 3; verification forge-security 7
---
## Mistake
A tool turned web pages into text for a model and kept elements that browsers do not show. A hostile page could give orders that the owner never saw when checking it. The first fix handled "hidden" and "display:none", but a closed dialog, a popover and "content-visibility:hidden" still came through.

## Rule
- Drop what a browser does not show: hidden, aria-hidden, display:none, visibility:hidden, content-visibility:hidden, template, noscript, closed dialog, popover, datalist.
- Drop the fallback text inside canvas, video, audio and object elements as well.
- Follow open and wrongly closed elements as browsers do, and compare the result with a real browser on broken pages.
- Treat this filter as a reduction only. Stylesheet classes, tiny or white text get through, so mark the rest as untrusted data too.

## Counter-case
Honest pages use broken HTML and collapsed sections. Closed "details" sections stay, because a visitor can open them. One unclosed hidden element must not swallow far more than a browser would hide. Losing a few icon labels marked aria-hidden is acceptable.

## Check
- Given a page with text in a closed dialog, a popover and a display:none element, when it is converted, then none of these texts appear.
- Given a page with a closed "details" section, when it is converted, then its text is kept.
- Given a visible article after a correctly closed hidden element, when it is converted, then the article is complete.
