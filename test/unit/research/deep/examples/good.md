## Answer

The default page size of Riverdb is 16 KiB [1][2][3]. It changed with version 5.0.0, which came out on 14 September 2025; before that it was 4096 bytes [2][4]. Large rows are read faster with it, but a database takes about 3 percent more space [5].

## How sure is this?

- **The default page size today:** Well supported: as far as we can tell, three independent sources say the same, among them a study and the maker or operator. Newest source: 2 March 2026. [1][2][3]
- **The day of the change:** The maker or operator itself says this. No independent source was found that confirms it. Newest source: 14 September 2025. [4]
- **The reason for the change:** As far as we can tell, two independent sources write about this, among them a study and the maker or operator. A single statement may still rest on only one of them. Newest source: November 2025. [5][6]

## The page size and when it changed

The documentation names 16 KiB as the default [1]. The release notes say the same in bytes: 16384 instead of 4096 [2].

## Why it was changed

The makers name faster reading of large rows, at the price of about 3 percent more space [5]. “Reading many rows in order was 22 percent faster with 16 KiB pages than with 4 KiB pages.” [6]

## The evidence

| No. | What it says | Word for word | Source | Kind and date |
|---|---|---|---|---|
| 1 | The default page size of Riverdb is 16 KiB. | “The default page size is 16 KiB since version 5.0.” | [Storage settings](https://riverdb.example/docs/storage) (riverdb.example) | maker or operator, 2 March 2026 |
| 2 | (as quoted) | “The default page size is now 16384 bytes instead of 4096 bytes.” | [Riverdb 5.0.0](https://github.com/riverdb/riverdb/releases/tag/v5.0.0) (github.com) | maker or operator, 14 September 2025 |
| 3 | (as quoted) | “Riverdb uses pages of 16 KiB by default.” | [Page sizes in small databases](https://doi.org/10.5555/pages.2025) (doi.org) | study, November 2025 |
| 4 | The default changed with version 5.0.0 on 14 September 2025. | “Riverdb 5.0.0 was released on 14 September 2025. The default page size is now 16384 bytes instead of 4096 bytes.” | [Riverdb 5.0.0](https://github.com/riverdb/riverdb/releases/tag/v5.0.0) (github.com) | maker or operator, 14 September 2025 |
| 5 | Large rows are read faster, and a database takes about 3 percent more space. | “Large rows are read faster with it, and a database takes about 3 percent more space.” | [Riverdb 5.0.0](https://github.com/riverdb/riverdb/releases/tag/v5.0.0) (github.com) | maker or operator, 14 September 2025 |
| 6 | (as quoted) | “Reading many rows in order was 22 percent faster with 16 KiB pages than with 4 KiB pages.” | [Page sizes in small databases](https://doi.org/10.5555/pages.2025) (doi.org) | study, November 2025 |

## How this was made

- **Date:** 15 December 2026
- **Searches:** 2 in 1 round: “Riverdb default page size”, “Riverdb page size change release”
- **Sources asked:** Web search (12 results), GitHub releases (3 results), Papers (4 results). The tools for these were built by AutoForge: GitHub releases, Papers
- **Pages:** 3 read
- **Statements left out:** 1, because it fits none of the points we looked for
- **Questions to the language model:** 8 of at most 15 (1 for planning, 3 for reading, 2 for checking, 2 for writing), by small-model-1
- **Who wrote what:** A language model chose the sentences in the pages and worded the statements. The program copied the quotations, links and dates from the pages itself, and compared numbers, dates and names with them. To be sure, read the quotation next to a statement.
