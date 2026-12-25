---
id: cut-off-output-is-not-complete
title: Generated text is complete only when it proves its end
applies: [model-output, verification]
kinds: [any]
severity: medium
source: review 2026-12-25, forge-correctness 9; verification forge-builder 4
---
## Mistake
A model reached its output limit in the middle of a page, and the tool appended whatever came next. The apology "I am sorry, I cannot see the previous file" landed on the page. After the first fix a model that sent the whole page again produced a file with the document in it twice, and "Here is the rest" became visible text. All three were reported as verified.

## Rule
- Ask for an explicit end marker, and treat an answer that stopped at the length limit as unfinished.
- Accept a continuation only if it ends with the marker or closes the code block that was open.
- If the continuation begins with the first lines of the file, use it alone as the whole file.
- In code and pages, reject a continuation that opens with prose, and ask again. In a text, prose is what was asked for.
- Check the shape of formats that have no compiler: one doctype and one closing html tag, balanced braces in CSS, JSON that parses.
- Plan smaller files, so that one answer holds a whole file.

## Counter-case
HTML fragments, templates and plain text have no closing tag; demand one only from a file that starts as a full document. Repeating a few lines at the seam is normal: remove the overlap and keep the line breaks instead of rejecting the answer.

## Check
- Given a cut-off page and an apology as continuation, when it is joined, then it is rejected and asked again.
- Given a continuation that restarts the page, when it is joined, then the file has exactly one document.
- Given an HTML fragment that ends normally, when it is checked, then it is accepted.
