export function processRecords(headers, rows, options = {}) {
  const { filters = {}, select = [] } = options;

  // Validate filter columns exist in headers
  for (const col of Object.keys(filters)) {
    if (!headers.includes(col)) {
      return { result: null, error: new Error(`Error: Unknown column: ${col}`) };
    }
  }

  // Validate select columns exist in headers
  for (const col of select) {
    if (!headers.includes(col)) {
      return { result: null, error: new Error(`Error: Unknown column: ${col}`) };
    }
  }

  const result = [];

  for (const row of rows) {
    // Build a record map for this row
    const record = {};
    for (let i = 0; i < headers.length; i++) {
      record[headers[i]] = row[i] !== undefined ? row[i] : "";
    }

    // Evaluate filters (logical AND)
    let matchesAll = true;
    for (const [filterCol, filterVal] of Object.entries(filters)) {
      if (record[filterCol] !== filterVal) {
        matchesAll = false;
        break;
      }
    }

    if (!matchesAll) {
      continue;
    }

    // Project columns
    if (select.length > 0) {
      const projected = {};
      for (const col of select) {
        projected[col] = record[col];
      }
      result.push(projected);
    } else {
      result.push(record);
    }
  }

  return { result, error: null };
}
