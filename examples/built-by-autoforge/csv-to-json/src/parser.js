export function parseCSV(text) {
  if (!text || typeof text !== "string") {
    return [];
  }

  const rows = [];
  let currentRow = [];
  let currentField = "";
  
  let inQuotes = false;
  let i = 0;
  const len = text.length;

  while (i < len) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        // Check for escaped double quote ("")
        if (i + 1 < len && text[i + 1] === '"') {
          currentField += '"';
          i += 2;
        } else {
          // Closing quote
          inQuotes = false;
          i++;
        }
      } else {
        currentField += char;
        i++;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
        i++;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = "";
        i++;
      } else if (char === '\r') {
        // Handle CRLF or standalone CR
        if (i + 1 < len && text[i + 1] === '\n') {
          i++; // Skip \n
        }
        currentRow.push(currentField);
        currentField = "";
        rows.push(currentRow);
        currentRow = [];
        i++;
      } else if (char === '\n') {
        currentRow.push(currentField);
        currentField = "";
        rows.push(currentRow);
        currentRow = [];
        i++;
      } else {
        currentField += char;
        i++;
      }
    }
  }

  // Push the final field and row if there's any content or if the last char was a delimiter
  if (currentField !== "" || currentRow.length > 0 || (text.length > 0 && text[text.length - 1] === ',')) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  // Filter out any trailing completely empty rows if file ends with newlines,
  // but keep rows if they have at least one field.
  // RFC 4180 / standard CSV often has an empty row at EOF if newline is trailing.
  while (rows.length > 0) {
    const lastRow = rows[rows.length - 1];
    if (lastRow.length === 1 && lastRow[0] === "") {
      rows.pop();
    } else {
      break;
    }
  }

  return rows;
}
