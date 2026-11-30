const nameColumns = new Set([
  "name",
  "full name",
  "participant name",
  "visitor name",
  "attendee name",
]);

export function formatNameCell(column, value) {
  const normalizedColumn = String(column)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (value == null || !nameColumns.has(normalizedColumn)) return value;

  return String(value).replace(/,/g, " ").replace(/\s+/g, " ").trim();
}
