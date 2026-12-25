import fs from "node:fs";
import { parseArgs } from "./cli-parser.js";
import { parseCSV } from "./parser.js";
import { processRecords } from "./processor.js";

const VERSION = "1.0.0";

const USAGE = `Usage: csvkit-lite <input.csv> [options]

Options:
  --filter column=value   Filter rows by column value (can be specified multiple times)
  --select col1,col2      Project only specified columns
  --pretty                Pretty-print JSON with 2-space indentation
  --out <filepath>        Write output to file instead of stdout
  -h, --help              Show help information
  -v, --version           Show version number
`;

export async function main(argv, io) {
  const options = parseArgs(argv);

  if (options.help) {
    io.stdout.write(USAGE);
    return 0;
  }

  if (options.version) {
    io.stdout.write(`${VERSION}\n`);
    return 0;
  }

  if (options.parseError) {
    io.stderr.write(`Error: ${options.parseError}\n`);
    return 1;
  }

  if (!options.inputFile) {
    io.stderr.write(`Error: Missing input CSV file path\n${USAGE}`);
    return 1;
  }

  if (!fs.existsSync(options.inputFile)) {
    io.stderr.write(`Error: File not found: ${options.inputFile}\n`);
    return 1;
  }

  let text;
  try {
    text = fs.readFileSync(options.inputFile, "utf8");
  } catch (err) {
    io.stderr.write(`Error: Failed to read file: ${err.message}\n`);
    return 1;
  }

  const csvRows = parseCSV(text);
  if (csvRows.length === 0) {
    const jsonOutput = options.pretty ? "[]\n" : "[]";
    if (options.outFile) {
      try {
        fs.writeFileSync(options.outFile, jsonOutput, "utf8");
      } catch (err) {
        io.stderr.write(`Error: Failed to write output file: ${err.message}\n`);
        return 1;
      }
    } else {
      io.stdout.write(jsonOutput);
    }
    return 0;
  }

  const headers = csvRows[0];
  const dataRows = csvRows.slice(1);

  // Convert array of filters to object format expected by processRecords
  const filtersObj = {};
  for (const f of options.filters) {
    filtersObj[f.column] = f.value;
  }

  const { result, error } = processRecords(headers, dataRows, {
    filters: filtersObj,
    select: options.selectCols || []
  });

  if (error) {
    io.stderr.write(`${error.message}\n`);
    return 1;
  }

  const jsonOutput = options.pretty
    ? JSON.stringify(result, null, 2) + "\n"
    : JSON.stringify(result);

  if (options.outFile) {
    try {
      fs.writeFileSync(options.outFile, jsonOutput, "utf8");
    } catch (err) {
      io.stderr.write(`Error: Failed to write output file: ${err.message}\n`);
      return 1;
    }
  } else {
    io.stdout.write(jsonOutput);
  }

  return 0;
}
