function normalizeHeader(header) {
  return String(header ?? "").trim().toLowerCase();
}

function getText(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function countBy(records, getValue) {
  const counts = new Map();

  records.forEach((record) => {
    const value = getValue(record) || "(Not provided)";
    counts.set(value, (counts.get(value) ?? 0) + 1);
  });

  return [...counts.entries()]
    .map(([label, count]) => ({ label, count }))
    .sort((left, right) => right.count - left.count || left.label.localeCompare(right.label));
}

function compareDayLabels(left, right) {
  const leftNumber = Number(left.match(/\bday\s*(\d+)/i)?.[1]);
  const rightNumber = Number(right.match(/\bday\s*(\d+)/i)?.[1]);

  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return leftNumber - rightNumber;
  }

  return left.localeCompare(right);
}

export function getZohoAnalytics(importedFile) {
  if (importedFile?.source !== "Zoho public report") {
    return null;
  }

  const columns = importedFile.columns ?? [];
  const columnIndexes = new Map(
    columns.map((column, index) => [normalizeHeader(column), index]),
  );
  const requiredColumns = ["name", "campus", "designation", "day of visiting"];
  const missingColumns = requiredColumns.filter(
    (column) => !columnIndexes.has(column),
  );

  if (missingColumns.length > 0) {
    return null;
  }

  const rows = importedFile.sheets[0]?.rows.slice(1) ?? [];
  const records = rows.map((row, index) => ({
    id: importedFile.recordIds?.[index] ?? "",
    name: getText(row[columnIndexes.get("name")]),
    campus: getText(row[columnIndexes.get("campus")]),
    designation: getText(row[columnIndexes.get("designation")]),
    days: importedFile.dayValues?.[index] ?? [],
  }));
  const dayParticipants = new Map();

  records.forEach((record, index) => {
    const responseKey = record.id || `row-${index}`;

    for (const day of new Set(record.days)) {
      if (!dayParticipants.has(day)) {
        dayParticipants.set(day, new Set());
      }

      dayParticipants.get(day).add(responseKey);
    }
  });

  const dailyCounts = [...dayParticipants.entries()]
    .map(([label, participants]) => ({
      label,
      shortLabel: label.match(/\bday\s*\d+/i)?.[0] ?? label,
      count: participants.size,
    }))
    .sort((left, right) => compareDayLabels(left.label, right.label));
  const ids = records.map((record) => record.id).filter(Boolean);

  return {
    records,
    totalRegistrations: records.length,
    uniqueResponseIds:
      ids.length === records.length ? new Set(ids).size : null,
    dailyCounts,
    totalAttendance: dailyCounts.reduce((sum, day) => sum + day.count, 0),
    multiDayRecords: records.filter(
      (record) => new Set(record.days).size > 1,
    ).length,
    missingCampus: records.filter((record) => !record.campus).length,
    campusCounts: countBy(records, (record) => record.campus),
    designationCounts: countBy(records, (record) => record.designation),
    locationFields: columns.filter((column) =>
      /\b(country|state|city)\b/i.test(column),
    ),
  };
}
