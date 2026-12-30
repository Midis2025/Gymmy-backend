import { AppError } from '@/lib/utils/AppError';

/**
 * CSV generation for administrative exports.
 *
 * The non-obvious hazard here is not CSV syntax but the spreadsheet that opens
 * the file. Excel, LibreOffice and Google Sheets all treat a leading `=`, `+`,
 * `-`, `@`, tab or carriage return as the start of a formula, so a member whose
 * display name is `=HYPERLINK("http://evil","Click")` becomes a live link in
 * whatever the administrator opens the export in — a payload the application
 * itself never executes but obligingly hands to a program that will.
 *
 * Quoting alone does not stop it: a quoted field is still parsed as a formula
 * once the quotes are stripped. The defence is to prefix any field that opens
 * with a trigger character so the spreadsheet reads it as text.
 */

/** Characters that make a spreadsheet treat a field as a formula. */
const FORMULA_TRIGGERS = ['=', '+', '-', '@', '\t', '\r'];

function stripUnsafeControlChars(input: string): string {
  let out = '';
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    if (code <= 0x1f && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      continue;
    }
    out += input.charAt(i);
  }
  return out;
}

/**
 * Neutralises a single field.
 *
 * A leading apostrophe is the conventional "treat as text" marker and is
 * stripped by every major spreadsheet on display, so the administrator still
 * reads the original value. The field is then quoted and its own quotes
 * doubled, which is ordinary RFC 4180 escaping.
 */
export function escapeCsvField(value: unknown): string {
  if (value === null || value === undefined) return '';

  let text: string;
  if (value instanceof Date) {
    text = value.toISOString();
  } else if (typeof value === 'number') {
    // A number cannot carry a formula, and quoting it would make some
    // spreadsheets read it as text.
    return Number.isFinite(value) ? String(value) : '';
  } else if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  } else {
    text = String(value);
  }

  // Strip control characters that would break the row structure outright.
  text = stripUnsafeControlChars(text);

  const firstChar = text.charAt(0);
  if (FORMULA_TRIGGERS.includes(firstChar)) {
    text = `'${text}`;
  }

  return `"${text.replace(/"/g, '""')}"`;
}

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => unknown;
}

/**
 * Upper bound on rows in a single export.
 *
 * An export is a synchronous response built in memory, so an unbounded one is
 * a way to exhaust the server by asking politely. Past the cap the caller is
 * told to narrow the range rather than served a file that silently omits the
 * rest — a truncated export that looks complete is worse than no export.
 */
export const MAX_EXPORT_ROWS = 10_000;

export function buildCsv<T>(columns: readonly CsvColumn<T>[], rows: readonly T[]): string {
  if (rows.length > MAX_EXPORT_ROWS) {
    throw new AppError(
      413,
      'EXPORT_TOO_LARGE',
      `This export would contain ${String(rows.length)} rows, above the ${String(MAX_EXPORT_ROWS)} limit. Narrow the date range or filters.`,
    );
  }

  const header = columns.map((c) => escapeCsvField(c.header)).join(',');
  const body = rows.map((row) => columns.map((c) => escapeCsvField(c.value(row))).join(','));

  // CRLF per RFC 4180, and a UTF-8 BOM so Excel on Windows reads non-ASCII
  // names correctly instead of mojibake.
  return `\uFEFF${[header, ...body].join('\r\n')}\r\n`;
}

/**
 * A filename that cannot escape the Content-Disposition header.
 *
 * Built from a fixed prefix and the date, with everything else stripped: a
 * filename assembled from user input is a header-injection vector.
 */
export function buildExportFilename(kind: string, now: Date): string {
  const safeKind = kind.replace(/[^a-z0-9-]/gi, '').slice(0, 40) || 'export';
  const stamp = now.toISOString().slice(0, 10);
  return `gymmy-${safeKind}-${stamp}.csv`;
}
