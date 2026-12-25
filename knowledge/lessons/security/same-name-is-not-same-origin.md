---
id: same-name-is-not-same-origin
title: Installing under an existing name must not replace something from another origin
applies: [capabilities, dependencies]
kinds: [any]
severity: high
source: review 2026-12-25, forge-security 4; verification forge-security, confirmed 4
---
## Mistake
A tool that installs plug-ins into itself recognised them by name and version only. A new build that happened to call its result "csv-tool 1.0.0" silently deleted an older, unrelated tool, and existing workflows ran the new code. A plug-in named like the built-in secret scanner could replace it and always report "nothing found".

## Rule
- Record the origin of everything installed: project, folder or built in. The same thing means the same name and the same origin.
- Refuse a name held by another origin, whatever the version and even if the holder is switched off. Name both origins in the message.
- Replace only on a person's explicit confirmation. Automatic installs never pass that confirmation.
- Allow only a narrow character set in names, so that look-alikes, capitals and trailing spaces cannot imitate one.
- Keep the replaced files, also for the same version, so that the person can go back.

## Counter-case
A new version from the same origin must install without questions, or every ordinary update becomes a chore. When a build hits a foreign name, the built project is not lost: keep it, report the conflict, and tell the person how to replace or rename.

## Check
- Given a tool from project A, when project B installs the same name, then it is refused and A's tool still runs.
- Given a built-in tool, when an automatic build produces the same name, then the built-in one stays active.
- Given a tool from project A, when A installs a newer version, then it is updated without a question.
