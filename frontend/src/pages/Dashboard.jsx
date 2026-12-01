import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import axios from "axios";
import Papa from "papaparse";
import { formatNameCell } from "../utils/nameFormatting";

const attendancePageSize = 25;
const mergedPreviewColumnDefinitions = [
  {
    label: "Name",
    aliases: [
      "name",
      "full name",
      "participant name",
      "visitor name",
      "attendee name",
    ],
  },
  { label: "Designation", aliases: ["designation", "job title", "role"] },
  { label: "Campus", aliases: ["campus", "campus name"] },
  {
    label: "Day of Visiting",
    aliases: [
      "day of visiting",
      "day of visit",
      "days of visit",
      "visit day",
      "day visited",
    ],
  },
];

function getErrorMessage(error, fallback) {
  return error.response?.data?.detail || error.message || fallback;
}

function getMergedPreviewColumns(columns) {
  const normalizedColumns = new Map(
    columns.map((column) => [
      String(column).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(),
      column,
    ]),
  );
  return mergedPreviewColumnDefinitions
    .map(({ label, aliases }) => ({
      label,
      column: aliases
        .map((alias) => normalizedColumns.get(alias))
        .find(Boolean),
    }))
    .filter(({ column }) => column);
}

function Dashboard({ activeDatasetId, setActiveDatasetId }) {
  const [datasets, setDatasets] = useState([]);
  const [selectedDatasetId, setSelectedDatasetId] = useState(activeDatasetId);
  const [reportUrl, setReportUrl] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [registrationSummaryResult, setRegistrationSummaryResult] =
    useState(null);
  const [attendanceReportResult, setAttendanceReportResult] = useState(null);
  const [attendanceStatusFilter, setAttendanceStatusFilter] = useState("All");
  const [attendanceSearch, setAttendanceSearch] = useState("");
  const [attendancePage, setAttendancePage] = useState(1);
  const [designationMergeResult, setDesignationMergeResult] = useState(null);
  const [designationTargets, setDesignationTargets] = useState({});
  const [manualDesignationSource, setManualDesignationSource] = useState("");
  const [manualDesignationTarget, setManualDesignationTarget] = useState("");
  const [pendingDesignationMerge, setPendingDesignationMerge] = useState(null);
  const [isSavingDesignationMerge, setIsSavingDesignationMerge] = useState(false);
  const [designationMergeActionError, setDesignationMergeActionError] =
    useState("");
  const [mergedDataResult, setMergedDataResult] = useState(null);
  const [isLoadingMergedData, setIsLoadingMergedData] = useState(false);
  const [mergedDataPage, setMergedDataPage] = useState(1);

  useEffect(() => {
    let isMounted = true;

    axios
      .get("/api/datasets")
      .then(({ data }) => {
        if (!isMounted) return;
        setDatasets(data);
        const selectedExists = data.some(
          (dataset) => dataset.id === activeDatasetId,
        );
        if (!selectedExists && data.length > 0) {
          setSelectedDatasetId(data[0].id);
          setActiveDatasetId(data[0].id);
        }
      })
      .catch((error) => {
        if (isMounted) {
          setErrorMessage(
            getErrorMessage(error, "Could not load saved datasets."),
          );
        }
      });

    return () => {
      isMounted = false;
    };
  }, [activeDatasetId, setActiveDatasetId]);

  useEffect(() => {
    if (!selectedDatasetId) return undefined;

    const controller = new AbortController();
    axios
      .get(
        `/api/datasets/${selectedDatasetId}/registration-summary`,
        { signal: controller.signal },
      )
      .then(({ data }) => {
        if (!controller.signal.aborted) {
          setRegistrationSummaryResult({ datasetId: selectedDatasetId, data });
        }
      })
      .catch((error) => {
        if (!axios.isCancel(error)) {
          setRegistrationSummaryResult({
            datasetId: selectedDatasetId,
            error: getErrorMessage(
              error,
              "Could not calculate visitor counts.",
            ),
          });
        }
      });

    return () => controller.abort();
  }, [selectedDatasetId]);

  useEffect(() => {
    if (!selectedDatasetId) return undefined;

    const controller = new AbortController();
    axios
      .get(`/api/datasets/${selectedDatasetId}/attendance`, {
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setAttendanceReportResult({ datasetId: selectedDatasetId, data });
        setAttendanceStatusFilter("All");
        setAttendanceSearch("");
        setAttendancePage(1);
      })
      .catch((error) => {
        if (!axios.isCancel(error) && !controller.signal.aborted) {
          setAttendanceReportResult({
            datasetId: selectedDatasetId,
            error: getErrorMessage(
              error,
              "Could not calculate event attendance.",
            ),
          });
        }
      });

    return () => controller.abort();
  }, [selectedDatasetId]);

  useEffect(() => {
    if (!selectedDatasetId) return undefined;

    const controller = new AbortController();
    axios
      .get(`/api/datasets/${selectedDatasetId}/designation-merges`, {
        signal: controller.signal,
      })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setDesignationMergeResult({ datasetId: selectedDatasetId, data });
        setDesignationTargets({});
        setManualDesignationSource("");
        setManualDesignationTarget("");
        setPendingDesignationMerge(null);
        setDesignationMergeActionError("");
      })
      .catch((error) => {
        if (!axios.isCancel(error) && !controller.signal.aborted) {
          setDesignationMergeResult({
            datasetId: selectedDatasetId,
            error: getErrorMessage(
              error,
              "Could not analyze designation values.",
            ),
          });
        }
      });

    return () => controller.abort();
  }, [selectedDatasetId]);

  async function importFile(event) {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    setErrorMessage("");
    setIsLoading(true);
    try {
      const body = new FormData();
      body.append("file", file);
      const { data } = await axios.post("/api/import/file", body);
      const importedSheets = data.sheets ?? [];
      if (importedSheets.length === 0) {
        throw new Error("The file contains no readable worksheets.");
      }
      setDatasets((current) => [...importedSheets, ...current]);
      setSelectedDatasetId(importedSheets[0].id);
      setActiveDatasetId(importedSheets[0].id);
    } catch (error) {
      setErrorMessage(getErrorMessage(error, "The file could not be imported."));
    } finally {
      setIsLoading(false);
      input.value = "";
    }
  }

  async function importZohoReport(event) {
    event.preventDefault();
    setErrorMessage("");
    setIsLoading(true);
    try {
      const { data } = await axios.post("/api/import/zoho-report", {
        url: reportUrl.trim(),
      });
      setDatasets((current) => [data.dataset, ...current]);
      setSelectedDatasetId(data.dataset.id);
      setActiveDatasetId(data.dataset.id);
      setReportUrl("");
    } catch (error) {
      setErrorMessage(
        getErrorMessage(error, "The Zoho report could not be imported."),
      );
    } finally {
      setIsLoading(false);
    }
  }

  function reviewDesignationMerge(action, sourceValue, canonicalValue) {
    setDesignationMergeActionError("");
    setPendingDesignationMerge({
      datasetId: selectedDatasetId,
      action,
      sourceValue,
      canonicalValue,
    });
  }

  async function confirmDesignationMerge() {
    if (!pendingDesignationMerge) return;
    setIsSavingDesignationMerge(true);
    setDesignationMergeActionError("");
    const { datasetId, action, sourceValue, canonicalValue } =
      pendingDesignationMerge;
    try {
      const path =
        action === "merge"
          ? `/api/datasets/${datasetId}/designation-merges`
          : `/api/datasets/${datasetId}/designation-merges/undo`;
      const payload =
        action === "merge"
          ? { source_value: sourceValue, canonical_value: canonicalValue }
          : { source_value: sourceValue };
      const { data } = await axios.post(path, payload);
      setDesignationMergeResult({ datasetId, data });
      setDesignationTargets({});
      setManualDesignationSource("");
      setManualDesignationTarget("");
      setPendingDesignationMerge(null);
      setMergedDataResult(null);
      setMergedDataPage(1);
      window.localStorage.setItem(
        `designation-merges-updated:${datasetId}`,
        new Date().toISOString(),
      );
      window.dispatchEvent(
        new CustomEvent("designation-merges-updated", {
          detail: { datasetId },
        }),
      );
    } catch (error) {
      setDesignationMergeActionError(
        getErrorMessage(error, "Could not update designation merges."),
      );
    } finally {
      setIsSavingDesignationMerge(false);
    }
  }

  async function loadMergedDataset() {
    if (!selectedDatasetId) return;
    const datasetId = selectedDatasetId;
    setIsLoadingMergedData(true);
    setMergedDataResult({ datasetId, loading: true });
    try {
      const { data } = await axios.post(
        `/api/datasets/${datasetId}/analytics`,
        {},
      );
      setMergedDataResult({ datasetId, data });
      setMergedDataPage(1);
    } catch (error) {
      setMergedDataResult({
        datasetId,
        error: getErrorMessage(error, "Could not load merged data."),
      });
    } finally {
      setIsLoadingMergedData(false);
    }
  }

  function downloadMergedDataset(report) {
    if (!report) return;
    try {
      const csv = Papa.unparse({
        fields: report.columns,
        data: report.records.map((record) =>
          report.columns.map((column) =>
            formatNameCell(column, record[column] ?? ""),
          ),
        ),
      });
      const objectUrl = URL.createObjectURL(
        new Blob([csv], { type: "text/csv;charset=utf-8;" }),
      );
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "merged-dataset.csv";
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch (error) {
      setMergedDataResult({
        datasetId: selectedDatasetId,
        error: getErrorMessage(error, "Could not create the CSV download."),
      });
    }
  }

  const selectedDataset = datasets.find(
    (dataset) => dataset.id === selectedDatasetId,
  );
  const summaryResult =
    registrationSummaryResult?.datasetId === selectedDatasetId
      ? registrationSummaryResult
      : null;
  const registrationSummary = summaryResult?.data ?? null;
  const isSummaryLoading = Boolean(selectedDatasetId && !summaryResult);
  const summaryError = summaryResult?.error ?? "";
  const attendanceResult =
    attendanceReportResult?.datasetId === selectedDatasetId
      ? attendanceReportResult
      : null;
  const attendanceReport = attendanceResult?.data ?? null;
  const attendanceError = attendanceResult?.error ?? "";
  const isAttendanceLoading = Boolean(selectedDatasetId && !attendanceResult);
  const designationMergeResultForDataset =
    designationMergeResult?.datasetId === selectedDatasetId
      ? designationMergeResult
      : null;
  const designationMergeReport = designationMergeResultForDataset?.data ?? null;
  const designationMergeError =
    designationMergeResultForDataset?.error ?? "";
  const isDesignationMergeLoading = Boolean(
    selectedDatasetId && !designationMergeResultForDataset,
  );
  const designationOptions = designationMergeReport?.canonical_values ?? [];
  const mergedDataResultForDataset =
    mergedDataResult?.datasetId === selectedDatasetId ? mergedDataResult : null;
  const mergedDatasetReport = mergedDataResultForDataset?.data ?? null;
  const mergedDatasetError = mergedDataResultForDataset?.error ?? "";
  const isMergedDatasetLoading = Boolean(
    isLoadingMergedData && mergedDataResultForDataset?.loading,
  );
  const mergedDatasetColumns = getMergedPreviewColumns(
    mergedDatasetReport?.columns ?? [],
  );
  const mergedDatasetRows = mergedDatasetReport?.records ?? [];
  const mergedDatasetPageCount = Math.max(
    1,
    Math.ceil(mergedDatasetRows.length / attendancePageSize),
  );
  const visibleMergedDatasetRows = mergedDatasetRows.slice(
    (mergedDataPage - 1) * attendancePageSize,
    mergedDataPage * attendancePageSize,
  );
  const previewColumns = selectedDataset?.columns ?? [];
  const previewRows = selectedDataset?.preview ?? [];
  const registrationCards = registrationSummary
    ? [
        ["Total registrations", registrationSummary.total_registrations],
        ["Unique visitors (all days)", registrationSummary.all_days_unique_visitors],
        ...registrationSummary.daily_visitors.map(
          ({ day, unique_visitors: uniqueVisitors }) => [
            `${day} visitors`,
            uniqueVisitors,
          ],
        ),
      ]
    : [];
  const dailyVisitorCounts =
    registrationSummary?.daily_visitors.map(
      ({ unique_visitors: uniqueVisitors }) => uniqueVisitors,
    ) ?? [];
  const dailyVisitorTotal = dailyVisitorCounts.every(Number.isFinite)
    ? dailyVisitorCounts.reduce((total, count) => total + count, 0)
    : null;
  const additionalDayCounts =
    dailyVisitorTotal !== null &&
    Number.isFinite(registrationSummary?.all_days_unique_visitors)
      ? dailyVisitorTotal - registrationSummary.all_days_unique_visitors
      : null;
  const attendanceRows = useMemo(() => {
    if (!attendanceReport?.available) return [];
    const query = attendanceSearch.trim().toLowerCase();
    return attendanceReport.records.filter((record) => {
      if (
        attendanceStatusFilter !== "All" &&
        record.attendance_status !== attendanceStatusFilter
      ) {
        return false;
      }
      return (
        !query ||
        Object.values(record).some((value) =>
          String(value ?? "").toLowerCase().includes(query),
        )
      );
    });
  }, [attendanceReport, attendanceSearch, attendanceStatusFilter]);
  const attendancePageCount = Math.max(
    1,
    Math.ceil(attendanceRows.length / attendancePageSize),
  );
  const visibleAttendanceRows = attendanceRows.slice(
    (attendancePage - 1) * attendancePageSize,
    attendancePage * attendancePageSize,
  );

  return (
    <main className="mx-auto max-w-7xl space-y-6 py-4 sm:space-y-8 sm:py-8">
      <header>
        <h1 className="text-2xl font-bold text-gray-800 sm:text-3xl">Dashboard</h1>
        <p className="mt-2 text-gray-500">
          Import, clean, and analyze event registration data.
        </p>
      </header>

      <section className="rounded-xl bg-white p-4 shadow-sm sm:p-6">
        <h2 className="text-xl font-semibold text-gray-800">Import data</h2>
        <p className="mt-2 text-sm text-gray-500">
          CSV and XLSX files are processed by Python and saved in PostgreSQL.
          Text is trimmed and blank cells are normalized before saving.
        </p>
        <label
          htmlFor="registration-file-upload"
          className="mt-5 flex max-w-xl cursor-pointer flex-col rounded-lg border border-blue-200 bg-blue-50 p-5 transition hover:border-blue-400 hover:bg-blue-100"
        >
          <span className="font-semibold text-blue-900">Upload CSV/XLSX</span>
          <span className="mt-1 text-sm text-blue-700">
            Up to 10 MB per file and 25,000 rows per worksheet.
          </span>
          <input
            id="registration-file-upload"
            type="file"
            accept=".csv,.xlsx"
            className="sr-only"
            disabled={isLoading}
            onChange={importFile}
          />
        </label>

        <div className="mt-6 max-w-xl border-t border-gray-200 pt-5">
          <h3 className="font-semibold text-gray-800">
            Or import a public Zoho report
          </h3>
          <form
            className="mt-3 flex flex-col gap-3 sm:flex-row"
            onSubmit={importZohoReport}
          >
            <label className="sr-only" htmlFor="zoho-report-url">
              Public Zoho Forms report URL
            </label>
            <input
              id="zoho-report-url"
              type="url"
              value={reportUrl}
              onChange={(event) => setReportUrl(event.target.value)}
              placeholder="https://forms.zohopublic.com/.../reportperma/..."
              required
              disabled={isLoading}
              className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm"
            />
            <button
              type="submit"
              disabled={isLoading}
              className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60"
            >
              Import report
            </button>
          </form>
        </div>

        {isLoading && (
          <p className="mt-4 text-sm text-gray-600" role="status">
            Processing and saving data…
          </p>
        )}
        {errorMessage && (
          <p className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
            {errorMessage}
          </p>
        )}
      </section>

      <section className="rounded-xl bg-white p-4 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-xl font-semibold text-gray-800">
              Saved datasets
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              Choose a saved import to preview or analyze.
            </p>
          </div>
          {selectedDataset && (
            <Link
              to="/analytics"
              className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700"
            >
              Open Analytics
            </Link>
          )}
        </div>

        {datasets.length === 0 ? (
          <p className="mt-5 text-sm text-gray-500">
            No saved datasets yet. Import a spreadsheet or Zoho report to begin.
          </p>
        ) : (
          <>
            <label className="mt-5 block max-w-xl text-sm font-medium text-gray-700">
              Dataset
              <select
                className="mt-2 w-full rounded-lg border border-gray-300 bg-white px-3 py-2"
                value={selectedDatasetId}
                onChange={(event) => {
                  setSelectedDatasetId(event.target.value);
                  setActiveDatasetId(event.target.value);
                }}
              >
                {datasets.map((dataset) => (
                  <option key={dataset.id} value={dataset.id}>
                    {dataset.name} — {dataset.record_count} rows ({dataset.source})
                  </option>
                ))}
              </select>
            </label>

            {selectedDataset && (
              <>
                <div className="mt-5 grid gap-4 sm:grid-cols-3">
                  {[
                    ["Rows", selectedDataset.record_count],
                    ["Columns", previewColumns.length],
                    ["Import source", selectedDataset.source],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-lg bg-gray-50 p-4">
                      <p className="text-sm text-gray-500">{label}</p>
                      <p className="mt-1 text-xl font-semibold text-gray-800">
                        {value}
                      </p>
                    </div>
                  ))}
                </div>
                <div className="mt-6 border-t border-gray-200 pt-5">
                  <h3 className="font-semibold text-gray-800">
                    Registration and visitor counts
                  </h3>
                  <p className="mt-1 text-sm text-gray-500">
                    Counts use distinct nonblank names. Multi-day registrations
                    count once per day, while the all-days total deduplicates
                    visitors across Days 1–3.
                  </p>
                  {isSummaryLoading && (
                    <p className="mt-4 text-sm text-gray-600" role="status">
                      Calculating visitor counts…
                    </p>
                  )}
                  {summaryError && (
                    <p
                      className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                      role="alert"
                    >
                      {summaryError}
                    </p>
                  )}
                  {registrationSummary && (
                    <>
                      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                        {registrationCards.map(([label, value]) => (
                          <div
                            key={label}
                            className="rounded-lg bg-blue-50 p-4"
                          >
                            <p className="text-sm text-gray-600">{label}</p>
                            <p className="mt-1 text-xl font-semibold text-gray-800">
                              {value ?? "—"}
                            </p>
                          </div>
                        ))}
                      </div>
                      {additionalDayCounts > 0 && (
                        <p className="mt-3 rounded-lg bg-blue-50 p-3 text-sm text-blue-900">
                          Days 1–3 add up to{" "}
                          <strong>{dailyVisitorTotal.toLocaleString()}</strong>{" "}
                          daily visitor counts, which is{" "}
                          <strong>
                            {additionalDayCounts.toLocaleString()}
                          </strong>{" "}
                          more than the{" "}
                          <strong>
                            {registrationSummary.all_days_unique_visitors.toLocaleString()}
                          </strong>{" "}
                          all-days unique visitors. Visitors attending multiple
                          days count once on each day, so this difference is
                          extra day-counts, not necessarily extra people.
                        </p>
                      )}
                      {(!registrationSummary.identity_column ||
                        !registrationSummary.day_column) && (
                        <p className="mt-3 text-sm text-gray-500">
                          Unique visitor counts require a name column and a day
                          of visiting column.
                        </p>
                      )}
                    </>
                  )}
                </div>
                <section className="mt-6 border-t border-gray-200 pt-5">
                  <h3 className="font-semibold text-gray-800">
                    Registrations vs. event attendance
                  </h3>
                  <p className="mt-1 text-sm text-gray-500">
                    The Day of Visiting field indicates attendance. People are
                    matched by name; a person is visited if any registration
                    lists an event day.
                  </p>
                  {isAttendanceLoading && (
                    <p className="mt-4 text-sm text-gray-600" role="status">
                      Loading attendance details…
                    </p>
                  )}
                  {attendanceError && (
                    <p
                      className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                      role="alert"
                    >
                      {attendanceError}
                    </p>
                  )}
                  {attendanceReport && !attendanceReport.available && (
                    <p className="mt-4 text-sm text-gray-500">
                      {attendanceReport.reason}
                    </p>
                  )}
                  {attendanceReport?.available && (
                    <>
                      <div className="mt-4 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
                        {[
                          [
                            "Registration records",
                            attendanceReport.total_registrations,
                          ],
                          [
                            "Unique registered people",
                            attendanceReport.unique_registered_people,
                          ],
                          ["Visited people", attendanceReport.visited_people],
                          [
                            "Not visited people",
                            attendanceReport.not_visited_people,
                          ],
                          [
                            "Attendance rate",
                            `${attendanceReport.attendance_rate}%`,
                          ],
                        ].map(([label, value]) => (
                          <div
                            key={label}
                            className="rounded-lg bg-gray-50 p-4"
                          >
                            <p className="text-sm text-gray-500">{label}</p>
                            <p className="mt-1 text-xl font-semibold text-gray-800">
                              {value}
                            </p>
                          </div>
                        ))}
                      </div>
                      <p className="mt-3 text-xs text-gray-500">
                        Registration records count rows; people totals count
                        distinct nonblank names. Visited (
                        {attendanceReport.visited_people}) + not visited (
                        {attendanceReport.not_visited_people}) ={" "}
                        {attendanceReport.unique_registered_people} unique
                        registered people. Records without a name are shown
                        below but excluded from people totals.
                      </p>
                      <div className="mt-5 grid gap-3 sm:grid-cols-2">
                        <label className="grid gap-1 text-sm font-medium text-gray-700">
                          Search registrations
                          <input
                            type="search"
                            value={attendanceSearch}
                            onChange={(event) => {
                              setAttendanceSearch(event.target.value);
                              setAttendancePage(1);
                            }}
                            placeholder="Search name or details"
                            className="rounded-lg border border-gray-300 px-3 py-2 font-normal"
                          />
                        </label>
                        <label className="grid gap-1 text-sm font-medium text-gray-700">
                          Attendance status
                          <select
                            value={attendanceStatusFilter}
                            onChange={(event) => {
                              setAttendanceStatusFilter(event.target.value);
                              setAttendancePage(1);
                            }}
                            className="rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal"
                          >
                            <option value="All">All registrations</option>
                            <option value="Visited">Visited</option>
                            <option value="Not visited">Not visited</option>
                          </select>
                        </label>
                      </div>
                      <div className="mt-4 overflow-x-auto rounded-lg border border-gray-200">
                        <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
                          <thead className="bg-gray-50 text-gray-600">
                            <tr>
                              <th className="px-4 py-2 font-medium">
                                Attendance
                              </th>
                              {previewColumns.map((column) => (
                                <th
                                  key={column}
                                  className="px-4 py-2 font-medium"
                                >
                                  {column}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-100">
                            {visibleAttendanceRows.map((row, index) => (
                              <tr key={`${attendancePage}-${index}`}>
                                <td className="px-4 py-2">
                                  <span
                                    className={`rounded-full px-2 py-1 text-xs font-medium ${
                                      row.attendance_status === "Visited"
                                        ? "bg-green-100 text-green-800"
                                        : "bg-gray-100 text-gray-700"
                                    }`}
                                  >
                                    {row.attendance_status}
                                  </span>
                                </td>
                                {previewColumns.map((column) => {
                                  const value = row[column];
                                  const displayValue = formatNameCell(
                                    column,
                                    value,
                                  );
                                  const isDesignation =
                                    column.trim().toLowerCase() === "designation";
                                  return (
                                    <td
                                      key={column}
                                      className="px-4 py-2 text-gray-700"
                                    >
                                      {isDesignation &&
                                      value != null &&
                                      String(value).trim() ? (
                                        <Link
                                          to="/analytics"
                                          state={{
                                            filterColumn: column,
                                            filterValue: String(value),
                                          }}
                                          aria-label={`View all ${value} records in Analytics`}
                                          className="font-medium text-blue-700 underline decoration-dotted underline-offset-2 hover:text-blue-900"
                                        >
                                          {value}
                                        </Link>
                                      ) : (
                                        displayValue == null ||
                                        displayValue === ""
                                          ? "(Not provided)"
                                          : displayValue
                                      )}
                                    </td>
                                  );
                                })}
                              </tr>
                            ))}
                            {attendanceRows.length === 0 && (
                              <tr>
                                <td
                                  colSpan={previewColumns.length + 1}
                                  className="px-4 py-8 text-center text-gray-500"
                                >
                                  No registrations match these filters.
                                </td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      <div className="mt-3 flex items-center justify-between">
                        <span className="text-sm text-gray-600">
                          Showing{" "}
                          {attendanceRows.length
                            ? (attendancePage - 1) * attendancePageSize + 1
                            : 0}
                          {"-"}
                          {Math.min(
                            attendancePage * attendancePageSize,
                            attendanceRows.length,
                          )}{" "}
                          of {attendanceRows.length}
                        </span>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setAttendancePage((page) => Math.max(1, page - 1))
                            }
                            disabled={attendancePage === 1}
                            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:opacity-50"
                          >
                            Previous
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setAttendancePage((page) =>
                                Math.min(attendancePageCount, page + 1),
                              )
                            }
                            disabled={attendancePage >= attendancePageCount}
                            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:opacity-50"
                          >
                            Next
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </section>
                {!attendanceReport?.available && (
                  <div className="mt-6 overflow-x-auto rounded-lg border border-gray-200">
                    <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
                      <thead className="bg-gray-50 text-gray-600">
                        <tr>
                          {previewColumns.map((column) => (
                            <th key={column} className="px-4 py-2 font-medium">
                              {column}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-gray-100">
                        {previewRows.map((row, index) => (
                          <tr key={index}>
                            {previewColumns.map((column) => {
                              const value = row[column];
                              const displayValue = formatNameCell(
                                column,
                                value,
                              );
                              const isDesignation =
                                column.trim().toLowerCase() === "designation";
                              return (
                                <td
                                  key={column}
                                  className="px-4 py-2 text-gray-700"
                                >
                                  {isDesignation &&
                                  value != null &&
                                  String(value).trim() ? (
                                    <Link
                                      to="/analytics"
                                      state={{
                                        filterColumn: column,
                                        filterValue: String(value),
                                      }}
                                      aria-label={`View all ${value} records in Analytics`}
                                      className="font-medium text-blue-700 underline decoration-dotted underline-offset-2 hover:text-blue-900"
                                    >
                                      {value}
                                    </Link>
                                  ) : (
                                    displayValue == null ||
                                    displayValue === ""
                                      ? "(Not provided)"
                                      : displayValue
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                        {previewRows.length === 0 && (
                          <tr>
                            <td
                              colSpan={Math.max(previewColumns.length, 1)}
                              className="px-4 py-8 text-center text-gray-500"
                            >
                              This dataset contains no rows.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                )}
                <section className="mt-6 border-t border-gray-200 pt-5">
                  <h3 className="font-semibold text-gray-800">
                    Designation cleanup
                  </h3>
                  <p className="mt-1 text-sm text-gray-500">
                    Review similar labels and merge them for analytics. Saved
                    merges are dataset-specific; imported rows remain unchanged.
                  </p>
                  {isDesignationMergeLoading && (
                    <p className="mt-4 text-sm text-gray-600" role="status">
                      Checking designation labels…
                    </p>
                  )}
                  {designationMergeError && (
                    <p
                      className="mt-4 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                      role="alert"
                    >
                      {designationMergeError}
                    </p>
                  )}
                  {designationMergeReport && !designationMergeReport.available && (
                    <p className="mt-4 text-sm text-gray-500">
                      {designationMergeReport.reason}
                    </p>
                  )}
                  {designationMergeReport?.available && (
                    <>
                      {designationMergeReport.suggestions_truncated && (
                        <p className="mt-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-800">
                          Similarity checks are limited to the 1,000 most
                          common designation labels. You can still select
                          labels below for a manual merge.
                        </p>
                      )}
                      <div className="mt-4">
                        <h4 className="text-sm font-semibold text-gray-700">
                          Suggested matches (
                          {designationMergeReport.similarity_threshold}%+
                          similarity)
                        </h4>
                        {designationMergeReport.suggestions.length === 0 ? (
                          <p className="mt-2 text-sm text-gray-500">
                            No similar designation labels need review.
                          </p>
                        ) : (
                          <div className="mt-2 space-y-3">
                            {designationMergeReport.suggestions.map(
                              (suggestion) => {
                                const targetValue =
                                  designationTargets[suggestion.source_value] ??
                                  suggestion.suggested_value;
                                return (
                                  <div
                                    key={suggestion.source_value}
                                    className="flex flex-col gap-3 rounded-lg border border-gray-200 p-3 sm:flex-row sm:items-center"
                                  >
                                    <div className="min-w-0 flex-1 text-sm text-gray-700">
                                      <span className="font-medium">
                                        {suggestion.source_value}
                                      </span>{" "}
                                      ({suggestion.source_count}) is similar to
                                    </div>
                                    <label className="grid gap-1 text-xs font-medium text-gray-600 sm:min-w-56">
                                      Merge into
                                      <select
                                        value={targetValue}
                                        onChange={(event) =>
                                          setDesignationTargets((current) => ({
                                            ...current,
                                            [suggestion.source_value]:
                                              event.target.value,
                                          }))
                                        }
                                        className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-800"
                                      >
                                        {designationOptions
                                          .filter(
                                            (option) =>
                                              option.value !==
                                              suggestion.source_value,
                                          )
                                          .map((option) => (
                                            <option
                                              key={option.value}
                                              value={option.value}
                                            >
                                              {option.value} ({option.count})
                                            </option>
                                          ))}
                                      </select>
                                    </label>
                                    <span className="text-xs text-gray-500">
                                      {suggestion.similarity}% match
                                    </span>
                                    <button
                                      type="button"
                                      disabled={
                                        isSavingDesignationMerge ||
                                        targetValue === suggestion.source_value
                                      }
                                      onClick={() =>
                                        reviewDesignationMerge(
                                          "merge",
                                          suggestion.source_value,
                                          targetValue,
                                        )
                                      }
                                      className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                      Review merge
                                    </button>
                                  </div>
                                );
                              },
                            )}
                          </div>
                        )}
                      </div>

                      <div className="mt-5 rounded-lg bg-gray-50 p-4">
                        <h4 className="text-sm font-semibold text-gray-700">
                          Merge other labels
                        </h4>
                        <p className="mt-1 text-xs text-gray-500">
                          Use this when two labels should be grouped even if
                          they were not suggested as similar.
                        </p>
                        <div className="mt-3 grid gap-3 sm:grid-cols-2">
                          <label className="grid gap-1 text-sm font-medium text-gray-700">
                            Label to merge
                            <select
                              value={manualDesignationSource}
                              onChange={(event) => {
                                setManualDesignationSource(event.target.value);
                                if (
                                  event.target.value === manualDesignationTarget
                                ) {
                                  setManualDesignationTarget("");
                                }
                              }}
                              className="rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal"
                            >
                              <option value="">Select a designation</option>
                              {designationOptions.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.value} ({option.count})
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="grid gap-1 text-sm font-medium text-gray-700">
                            Keep this label
                            <select
                              value={manualDesignationTarget}
                              onChange={(event) =>
                                setManualDesignationTarget(event.target.value)
                              }
                              className="rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal"
                            >
                              <option value="">Select a designation</option>
                              {designationOptions
                                .filter(
                                  (option) =>
                                    option.value !== manualDesignationSource,
                                )
                                .map((option) => (
                                  <option key={option.value} value={option.value}>
                                    {option.value} ({option.count})
                                  </option>
                                ))}
                            </select>
                          </label>
                        </div>
                        <button
                          type="button"
                          disabled={
                            isSavingDesignationMerge ||
                            !manualDesignationSource ||
                            !manualDesignationTarget
                          }
                          onClick={() =>
                            reviewDesignationMerge(
                              "merge",
                              manualDesignationSource,
                              manualDesignationTarget,
                            )
                          }
                          className="mt-3 rounded-lg border border-blue-600 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Review manual merge
                        </button>
                      </div>

                      <div className="mt-5">
                        <h4 className="text-sm font-semibold text-gray-700">
                          Saved merges
                        </h4>
                        {designationMergeReport.merges.length === 0 ? (
                          <p className="mt-2 text-sm text-gray-500">
                            No designation merges have been saved for this
                            dataset.
                          </p>
                        ) : (
                          <ul className="mt-2 divide-y divide-gray-200 rounded-lg border border-gray-200">
                            {designationMergeReport.merges.map((merge) => (
                              <li
                                key={merge.source_value}
                                className="flex flex-wrap items-center justify-between gap-3 p-3 text-sm"
                              >
                                <span className="text-gray-700">
                                  <span className="font-medium">
                                    {merge.source_value}
                                  </span>{" "}
                                  → {merge.canonical_value}
                                </span>
                                <button
                                  type="button"
                                  disabled={isSavingDesignationMerge}
                                  onClick={() =>
                                    reviewDesignationMerge(
                                      "undo",
                                      merge.source_value,
                                      merge.canonical_value,
                                    )
                                  }
                                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                                >
                                  Undo
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </>
                  )}
                </section>
                {designationMergeReport?.available && (
                  <section className="mt-6 border-t border-gray-200 pt-5">
                    <h3 className="font-semibold text-gray-800">
                      Merged data preview
                    </h3>
                    <p className="mt-1 text-sm text-gray-500">
                      Load this preview after reviewing your merges. It shows
                      all rows with the saved designation labels; the CSV
                      includes every source column.
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        disabled={isLoadingMergedData || isSavingDesignationMerge}
                        onClick={loadMergedDataset}
                        className="rounded-lg border border-blue-600 px-4 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50 disabled:cursor-wait disabled:opacity-50"
                      >
                        {isMergedDatasetLoading
                          ? "Loading merged data…"
                          : mergedDatasetReport
                            ? "Refresh merged preview"
                            : "Show merged data"}
                      </button>
                      {mergedDatasetReport && (
                        <button
                          type="button"
                          onClick={() =>
                            downloadMergedDataset(mergedDatasetReport)
                          }
                          className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700"
                        >
                          Download merged CSV
                        </button>
                      )}
                    </div>
                    {isMergedDatasetLoading && (
                      <p className="mt-3 text-sm text-gray-600" role="status">
                        Loading all rows…
                      </p>
                    )}
                    {mergedDatasetError && (
                      <p
                        className="mt-3 rounded-lg bg-red-50 p-3 text-sm text-red-700"
                        role="alert"
                      >
                        {mergedDatasetError}
                      </p>
                    )}
                    {mergedDatasetReport && (
                      <>
                        <p className="mt-3 text-sm text-gray-600">
                          {mergedDatasetRows.length} rows. This preview shows
                          the requested fields; the download contains all
                          columns.
                        </p>
                        {mergedDatasetColumns.length === 0 ? (
                          <p className="mt-3 text-sm text-gray-500">
                            No Name, Designation, Campus, or Day of Visiting
                            columns were found. You can still download the full
                            dataset.
                          </p>
                        ) : (
                          <>
                            <div className="mt-4 overflow-x-auto rounded-lg border border-gray-200">
                              <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
                                <thead className="bg-gray-50 text-gray-600">
                                  <tr>
                                    {mergedDatasetColumns.map(({ label }) => (
                                      <th
                                        key={label}
                                        className="px-4 py-2 font-medium"
                                      >
                                        {label}
                                      </th>
                                    ))}
                                  </tr>
                                </thead>
                                <tbody className="divide-y divide-gray-100">
                                  {visibleMergedDatasetRows.map(
                                    (row, index) => (
                                      <tr
                                        key={
                                          (mergedDataPage - 1) *
                                            attendancePageSize +
                                          index
                                        }
                                      >
                                        {mergedDatasetColumns.map(
                                          ({ label, column }) => {
                                            const value = row[column];
                                            return (
                                              <td
                                                key={label}
                                                className="px-4 py-2 text-gray-700"
                                              >
                                                {value == null || value === ""
                                                  ? "(Not provided)"
                                                  : String(value)}
                                              </td>
                                            );
                                          },
                                        )}
                                      </tr>
                                    ),
                                  )}
                                  {mergedDatasetRows.length === 0 && (
                                    <tr>
                                      <td
                                        colSpan={mergedDatasetColumns.length}
                                        className="px-4 py-8 text-center text-gray-500"
                                      >
                                        This dataset contains no rows.
                                      </td>
                                    </tr>
                                  )}
                                </tbody>
                              </table>
                            </div>
                            <div className="mt-3 flex items-center justify-between">
                              <span className="text-sm text-gray-600">
                                Showing{" "}
                                {mergedDatasetRows.length
                                  ? (mergedDataPage - 1) *
                                      attendancePageSize +
                                    1
                                  : 0}
                                {"-"}
                                {Math.min(
                                  mergedDataPage * attendancePageSize,
                                  mergedDatasetRows.length,
                                )}{" "}
                                of {mergedDatasetRows.length}
                              </span>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMergedDataPage((page) =>
                                      Math.max(1, page - 1),
                                    )
                                  }
                                  disabled={mergedDataPage === 1}
                                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:opacity-50"
                                >
                                  Previous
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setMergedDataPage((page) =>
                                      Math.min(
                                        mergedDatasetPageCount,
                                        page + 1,
                                      ),
                                    )
                                  }
                                  disabled={
                                    mergedDataPage >= mergedDatasetPageCount
                                  }
                                  className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:opacity-50"
                                >
                                  Next
                                </button>
                              </div>
                            </div>
                          </>
                        )}
                      </>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}
      </section>
      {pendingDesignationMerge?.datasetId === selectedDatasetId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="presentation"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="designation-merge-title"
            className="w-full max-w-md rounded-xl bg-white p-6 shadow-xl"
          >
            <h2
              id="designation-merge-title"
              className="text-lg font-semibold text-gray-800"
            >
              {pendingDesignationMerge.action === "merge"
                ? "Confirm designation merge"
                : "Undo designation merge"}
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              {pendingDesignationMerge.action === "merge" ? (
                <>
                  Group <strong>{pendingDesignationMerge.sourceValue}</strong>{" "}
                  under{" "}
                  <strong>{pendingDesignationMerge.canonicalValue}</strong> in
                  analytics? Imported rows will remain unchanged.
                </>
              ) : (
                <>
                  Restore{" "}
                  <strong>{pendingDesignationMerge.sourceValue}</strong> as a
                  separate analytics label?
                </>
              )}
            </p>
            {designationMergeActionError && (
              <p className="mt-3 text-sm text-red-700" role="alert">
                {designationMergeActionError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                type="button"
                disabled={isSavingDesignationMerge}
                onClick={() => setPendingDesignationMerge(null)}
                className="rounded-lg border border-gray-300 px-4 py-2 text-sm text-gray-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingDesignationMerge}
                onClick={confirmDesignationMerge}
                className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {isSavingDesignationMerge ? "Saving…" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export default Dashboard;
