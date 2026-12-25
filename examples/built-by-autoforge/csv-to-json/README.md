# csvkit-lite CLI Converter

A zero-dependency Node.js CLI tool that converts CSV files into JSON objects, supporting RFC 4180 parsing (commas inside quotes, escaped quotes, embedded newlines), filtering rows, selecting columns, pretty-printing, and writing output to files.

## Features

- **RFC 4180 compliant CSV parser and stdout JSON conversion** — Parses input CSV files into JSON arrays of objects using Node.js built-ins, correctly handling quoted fields containing commas, double double-quote escapes, and embedded newlines.
- **Row filtering and column selection** — Filters output rows by a column value match and projects only requested columns into the resulting JSON objects.
- **Pretty-print formatting and file output** — Supports indented JSON formatting and direct file output writing instead of stdout.
- **CLI argument validation and error reporting** — Validates input file existence and verifies that column names specified in `--filter` or `--select` exist in the CSV header.

## Requirements

Node.js 22.13 or newer. No packages to install.

## Run

```bash
node bin/cli.js --help
```

## Test

```bash
npm test
```

## Files

- `bin/cli.js` — Executable entry point script that invokes main() from src/main.js with command line arguments and process IO streams.
- `src/parser.js` — Parses raw CSV string data into array-based rows compliant with RFC 4180, handling quoted fields, escaped double quotes, and embedded newline characters.
- `src/cli-parser.js` — Parses CLI argument arrays into a structured options object containing input file path, multiple filter criteria, selected columns list, pretty-print flag, output target path, help, and version flags.
- `src/processor.js` — Validates filter and select column names against CSV header, filters rows matching all filter conditions (logical AND), and projects selected columns into JSON row objects.
- `src/main.js` — Main entry function that coordinates argument parsing, file reading via node:fs, CSV parsing, column/row processing, JSON formatting, output writing (file or stdout), and stderr error reporting.
- `test/parser.test.js` — Unit tests for parseCSV function ensuring RFC 4180 compliance, quotes escaping, commas in quotes, and embedded newlines.
- `test/cli-parser.test.js` — Unit tests for parseArgs function verifying parsing of --filter, --select, --pretty, --out, positional file path, --help, and --version.
- `test/processor.test.js` — Unit tests for processRecords validating header column validation, multiple filter evaluation with logical AND, and column selection projection.
- `test/main.test.js` — Integration tests for main() with mock io streams and temporary files, testing stdout output, --out file writing, error handling for missing files or unknown columns, and exit code values.

## Assumptions

- The first non-empty row of the CSV file represents header column names.
- Multiple `--filter` options if passed will be evaluated with logical AND.
- Node.js version 18+ environment with standard fs and path modules available.

---

Built and verified by AutoForge. The verification record is in `FORGE_REPORT.md`.
