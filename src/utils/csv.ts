// Turns one value into a safe CSV cell.
//
// 1. Formula injection: Excel / Google Sheets run a cell as a formula when it starts
//    with = + - @ (or tab / carriage return). We put a single quote in front so the
//    spreadsheet shows it as plain text instead.
// 2. CSV syntax: a cell containing a comma, quote or line break is wrapped in double
//    quotes, and quotes inside it are doubled.
export function csvCell(value: string | number): string {
  if (typeof value === 'number') {
    return String(value);
  }

  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    text = `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function toCsv(header: string[], rows: Array<Array<string | number>>): string {
  const lines = [header, ...rows].map((row) => row.map(csvCell).join(','));
  return `${lines.join('\r\n')}\r\n`;
}
