require("dotenv").config();

const cors = require("cors");
const express = require("express");

const app = express();
const port = Number(process.env.PORT) || 8787;
const zohoReportHost = "forms.zohopublic.com";
const zohoPageSize = 100;
const maxZohoRecords = 10000;

app.use(cors({ origin: process.env.CLIENT_ORIGIN || "http://localhost:5173" }));
app.use(express.json());

function parseZohoReportUrl(value) {
  let url;

  try {
    url = new URL(value);
  } catch {
    throw new Error("Enter a valid public Zoho Forms report URL.");
  }

  if (
    url.protocol !== "https:" ||
    url.hostname !== zohoReportHost ||
    url.port ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("Only public forms.zohopublic.com report links are supported.");
  }

  const match = url.pathname.match(
    /^\/([A-Za-z0-9_-]+)\/report\/([A-Za-z0-9_-]+)\/reportperma\/([A-Za-z0-9_-]+)\/?$/,
  );

  if (!match) {
    throw new Error("The URL must point to a public Zoho Forms report.");
  }

  return {
    origin: url.origin,
    portalName: match[1],
    reportLinkName: match[2],
    reportPermaLink: match[3],
  };
}

async function fetchZohoReportPage(endpoint, startindex) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      entries: {
        range: {
          startindex,
          pagesize: zohoPageSize,
        },
      },
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`Zoho returned HTTP ${response.status}.`);
  }

  let payload;

  try {
    payload = await response.json();
  } catch {
    throw new Error("Zoho returned an unreadable report response.");
  }

  if (!Array.isArray(payload.records) || !payload.report) {
    throw new Error("Zoho returned an unexpected report response.");
  }

  return payload;
}

function toCellText(value) {
  if (value === null || value === undefined) {
    return "";
  }

  if (Array.isArray(value)) {
    return value.map(toCellText).filter(Boolean).join(", ");
  }

  if (typeof value === "object") {
    return Object.values(value).map(toCellText).filter(Boolean).join(", ");
  }

  return String(value);
}

function toCellValues(value) {
  if (value === null || value === undefined) {
    return [];
  }

  if (Array.isArray(value)) {
    return value.flatMap(toCellValues);
  }

  if (typeof value === "object") {
    return Object.values(value).flatMap(toCellValues);
  }

  const text = String(value).trim();
  return text ? [text] : [];
}

function getZohoFieldValue(record, field) {
  const value = record[field.link_name];

  if (
    field.field_type === "NAME" &&
    value &&
    typeof value === "object" &&
    !Array.isArray(value)
  ) {
    return [value.Name_First, value.Name_Last].map(toCellText).filter(Boolean).join(", ");
  }

  return toCellText(value);
}

app.get("/api/health", (_request, response) => {
  response.json({ status: "ok" });
});

app.post("/api/import/zoho-report", async (request, response) => {
  let reportUrl;

  try {
    reportUrl = parseZohoReportUrl(request.body?.url);
  } catch (error) {
    return response.status(400).json({
      error: error instanceof Error ? error.message : "The report URL is invalid.",
    });
  }

  const endpoint = new URL(
    `/${reportUrl.portalName}/report/${reportUrl.reportLinkName}/reportperma/${reportUrl.reportPermaLink}/records`,
    reportUrl.origin,
  );

  try {
    const firstPage = await fetchZohoReportPage(endpoint, 1);
    const totalRecords = Number(firstPage.report.total_records);
    const fields = Object.values(firstPage.report.fields ?? {});

    if (!Number.isSafeInteger(totalRecords) || totalRecords < 0) {
      throw new Error("Zoho returned an invalid report record count.");
    }

    if (totalRecords > maxZohoRecords) {
      return response.status(413).json({
        error: `This report has more than ${maxZohoRecords} records. Export it as CSV/XLSX and upload the file instead.`,
      });
    }

    if (
      fields.length === 0 ||
      fields.some(
        (field) =>
          typeof field.display_name !== "string" ||
          typeof field.link_name !== "string",
      )
    ) {
      throw new Error("Zoho did not return usable report column information.");
    }

    const records = [...firstPage.records];

    while (records.length < totalRecords) {
      const nextPage = await fetchZohoReportPage(endpoint, records.length + 1);

      if (Number(nextPage.report.total_records) !== totalRecords) {
        throw new Error("The report changed while it was being imported. Please retry.");
      }

      if (nextPage.records.length === 0) {
        throw new Error("Zoho returned an incomplete report. Please retry.");
      }

      records.push(...nextPage.records);
    }

    if (records.length !== totalRecords) {
      throw new Error("Zoho returned an incomplete report. Please retry.");
    }

    const columns = fields.map((field) => field.display_name);
    const rows = records.map((record) =>
      fields.map((field) => getZohoFieldValue(record, field)),
    );
    const visitDayField = fields.find(
      (field) => field.display_name.toLowerCase() === "day of visiting",
    );

    return response.json({
      reportName:
        firstPage.report.display_name ||
        firstPage.report.name ||
        firstPage.report.link_name ||
        "Zoho Forms report",
      recordCount: records.length,
      columns,
      rows,
      dayValues: records.map((record) =>
        visitDayField ? toCellValues(record[visitDayField.link_name]) : [],
      ),
      recordIds: records.map((record) => record.RECORD_LINK_ID ?? null),
    });
  } catch (error) {
    console.error("Zoho report import failed:", error);

    return response.status(502).json({
      error:
        error instanceof Error
          ? error.message
          : "Unable to import the Zoho report.",
    });
  }
});

app.listen(port, () => {
  console.log(`API listening on http://localhost:${port}`);
});
