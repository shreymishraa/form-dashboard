import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router-dom";
import axios from "axios";
import Papa from "papaparse";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatNameCell } from "../utils/nameFormatting";

const pageSize = 25;

const attendeeFieldDefinitions = [
  {
    key: "name",
    label: "Name",
    aliases: [
      "name",
      "full name",
      "participant name",
      "visitor name",
      "attendee name",
    ],
  },
  {
    key: "campus",
    label: "Campus",
    aliases: ["campus", "campus name"],
  },
  {
    key: "day",
    label: "Day of Visit",
    aliases: [
      "day of visiting",
      "day of visit",
      "days of visit",
      "visit day",
      "day visited",
    ],
  },
  {
    key: "designation",
    label: "Designation",
    aliases: ["designation", "job title", "role"],
  },
];

function normalizeColumnName(column) {
  return String(column).trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function resolveAttendeeFields(columns) {
  const columnsByName = new Map(
    columns.map((column) => [normalizeColumnName(column), column]),
  );

  return attendeeFieldDefinitions
    .map((field) => ({
      ...field,
      column: field.aliases
        .map((alias) => columnsByName.get(normalizeColumnName(alias)))
        .find(Boolean),
    }))
    .filter((field) => field.column);
}

function countDistinctValues(records, column) {
  if (!column) return null;
  return new Set(
    records
      .map((record) => String(record[column] ?? "").trim())
      .filter(Boolean)
      .map((value) => value.toLocaleLowerCase()),
  ).size;
}

function BreakdownChart({
  title,
  description,
  data,
  color,
  valueName,
  emptyMessage,
  onSelect,
}) {
  return (
    <article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 className="font-semibold text-gray-900">{title}</h2>
      <p className="mt-1 text-sm text-gray-500">{description}</p>
      <div className="mt-4 h-72">
        {data.length === 0 ? (
          <p className="flex h-full items-center justify-center text-sm text-gray-500">
            {emptyMessage}
          </p>
        ) : (
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={data} layout="vertical" margin={{ left: 12, right: 20 }}>
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={145}
                tick={{ fontSize: 11 }}
                tickFormatter={(label) =>
                  String(label).length > 22
                    ? `${String(label).slice(0, 19)}…`
                    : label
                }
              />
              <Tooltip />
              <Bar
                dataKey="count"
                name={valueName}
                fill={color}
                cursor={onSelect ? "pointer" : "default"}
                onClick={(datum) => {
                  const point = datum?.payload ?? datum;
                  const value = point?.filterValue ?? point?.label;
                  if (onSelect && value !== undefined && value !== null) {
                    onSelect(String(value));
                  }
                }}
              />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>
    </article>
  );
}

function getErrorMessage(error, fallback) {
  return error.response?.data?.detail || error.message || fallback;
}

function EventDashboard() {
  const { eventId } = useParams();
  const location = useLocation();
  const [event, setEvent] = useState(null);
  const [loadedEventId, setLoadedEventId] = useState("");
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [sheetUrl, setSheetUrl] = useState("");
  const [googleStatus, setGoogleStatus] = useState(null);
  const [googleStatusError, setGoogleStatusError] = useState("");
  const [googleSheetsError, setGoogleSheetsError] = useState("");
  const [googleSpreadsheetTitle, setGoogleSpreadsheetTitle] = useState("");
  const [googleSheetTabs, setGoogleSheetTabs] = useState([]);
  const [selectedGoogleSheetId, setSelectedGoogleSheetId] = useState("");
  const [isLoadingGoogleTabs, setIsLoadingGoogleTabs] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isChangingSource, setIsChangingSource] = useState(false);
  const [connectionMode, setConnectionMode] = useState("zoho");
  const [zohoStatus, setZohoStatus] = useState(null);
  const [zohoForms, setZohoForms] = useState([]);
  const [selectedZohoFormId, setSelectedZohoFormId] = useState("");
  const [isLoadingZohoForms, setIsLoadingZohoForms] = useState(false);
  const [zohoFormsError, setZohoFormsError] = useState("");
  const [syncError, setSyncError] = useState("");
  const [syncMessage, setSyncMessage] = useState("");
  const [isSyncing, setIsSyncing] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const [filters, setFilters] = useState([]);
  const [filterDraft, setFilterDraft] = useState({ column: "", value: "" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [dataRevision, setDataRevision] = useState(0);
  const [designationMergeRevision, setDesignationMergeRevision] = useState(0);
  const syncInProgress = useRef(false);
  const zohoAuthResult = new URLSearchParams(location.search).get("zoho");
  const googleAuthResult = new URLSearchParams(location.search).get("google");

  useEffect(() => {
    let active = true;

    axios
      .get(`/api/events/${eventId}`)
      .then(({ data }) => {
        if (active) {
          setEvent(data);
          setLoadedEventId(eventId);
          setSheetUrl(data.google_sheet_url ?? "");
          setSelectedGoogleSheetId(
            data.google_sheet_auth ? data.google_sheet_gid ?? "" : "",
          );
          setGoogleSheetTabs([]);
          setGoogleSpreadsheetTitle("");
          setSelectedZohoFormId(data.zoho_form_id ?? "");
          setConnectionMode(
            data.source_type === "google_sheet" ? "google_sheet" : "zoho",
          );
          setIsChangingSource(false);
          setAnalysis(null);
          setErrorMessage("");
          setSyncError("");
          setFilters([]);
          setFilterDraft({ column: "", value: "" });
          setSearch("");
          setPage(1);
          setDataRevision(0);
          setLoadError(null);
        }
      })
      .catch((error) => {
        if (active) {
          setLoadError({
            eventId,
            message: getErrorMessage(error, "Could not load this event."),
          });
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [eventId]);

  useEffect(() => {
    let active = true;
    axios
      .get("/api/zoho/status")
      .then(({ data }) => {
        if (active) {
          setZohoStatus(data);
          setIsLoadingZohoForms(data.connected);
          if (data.connected) setZohoFormsError("");
        }
      })
      .catch((error) => {
        if (active) {
          setZohoFormsError(
            getErrorMessage(error, "Could not check the Zoho connection."),
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    axios
      .get("/api/google/status")
      .then(({ data }) => {
        if (active) {
          setGoogleStatus(data);
          setGoogleStatusError("");
        }
      })
      .catch((error) => {
        if (active) {
          setGoogleStatusError(
            getErrorMessage(error, "Could not check the Google connection."),
          );
        }
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!zohoStatus?.connected) return undefined;
    let active = true;
    axios
      .get("/api/zoho/forms")
      .then(({ data }) => {
        if (active) setZohoForms(data.forms);
      })
      .catch((error) => {
        if (active) {
          setZohoFormsError(
            getErrorMessage(error, "Could not load Zoho Forms."),
          );
        }
      })
      .finally(() => {
        if (active) setIsLoadingZohoForms(false);
      });
    return () => {
      active = false;
    };
  }, [zohoStatus?.connected]);

  const datasetId = event?.dataset_id;

  useEffect(() => {
    if (!datasetId) return undefined;

    const updatedKey = `designation-merges-updated:${datasetId}`;
    function refreshMergedDesignations() {
      setAnalysis(null);
      setPage(1);
      setDesignationMergeRevision((revision) => revision + 1);
    }
    function handleStorage(event) {
      if (event.key === updatedKey) refreshMergedDesignations();
    }
    function handleMergeUpdate(event) {
      if (event.detail?.datasetId === datasetId) refreshMergedDesignations();
    }

    window.addEventListener("storage", handleStorage);
    window.addEventListener("designation-merges-updated", handleMergeUpdate);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("designation-merges-updated", handleMergeUpdate);
    };
  }, [datasetId]);

  const syncEventData = useCallback(
    async (silent = false) => {
      if (!datasetId || syncInProgress.current) return;
      syncInProgress.current = true;
      if (!silent) {
        setIsSyncing(true);
        setSyncMessage("");
      }
      try {
        const { data } = await axios.post(`/api/events/${eventId}/sync`);
        setEvent(data.event);
        setSyncError("");
        if (data.data_changed) {
          setDataRevision((revision) => revision + 1);
          if (!silent) setSyncMessage("New data changes loaded.");
        } else if (!silent) {
          setSyncMessage("The dashboard is up to date.");
        }
      } catch (error) {
        setSyncError(getErrorMessage(error, "Could not sync event data."));
      } finally {
        syncInProgress.current = false;
        if (!silent) setIsSyncing(false);
      }
    },
    [datasetId, eventId],
  );

  useEffect(() => {
    if (!datasetId) return undefined;

    const initialSync = window.setTimeout(() => {
      void syncEventData(true);
    }, 0);
    const timer = window.setInterval(() => {
      void syncEventData(true);
    }, 30_000);
    return () => {
      window.clearTimeout(initialSync);
      window.clearInterval(timer);
    };
  }, [datasetId, syncEventData]);

  const filtersForRequest = useMemo(
    () => Object.fromEntries(filters.map(({ column, value }) => [column, value])),
    [filters],
  );

  useEffect(() => {
    if (!datasetId) return undefined;
    const controller = new AbortController();

    axios
      .post(
        `/api/datasets/${datasetId}/analytics`,
        {
          group_by: null,
          filters: filtersForRequest,
          search,
        },
        { signal: controller.signal },
      )
      .then(({ data }) => {
        setAnalysis(data);
        setErrorMessage("");
      })
      .catch((error) => {
        if (!axios.isCancel(error)) {
          setErrorMessage(
            getErrorMessage(error, "Could not calculate event analytics."),
          );
        }
      });

    return () => controller.abort();
  }, [datasetId, dataRevision, designationMergeRevision, filtersForRequest, search]);

  const records = analysis?.records ?? [];
  const attendeeFields = useMemo(
    () => resolveAttendeeFields(analysis?.columns ?? []),
    [analysis],
  );
  const attendeeColumns = attendeeFields.map((field) => field.column);
  const nameColumn = attendeeFields.find((field) => field.key === "name")?.column;
  const campusColumn = attendeeFields.find((field) => field.key === "campus")?.column;
  const dayColumn = attendeeFields.find((field) => field.key === "day")?.column;
  const designationColumn = attendeeFields.find(
    (field) => field.key === "designation",
  )?.column;
  const missingAttendeeFields = attendeeFieldDefinitions.filter(
    (definition) =>
      !attendeeFields.some((field) => field.key === definition.key),
  );
  const visualizations = analysis?.visualizations ?? {};
  const nameChartData = (visualizations.name_counts ?? []).map(
    ({ label, ...item }) => ({
      ...item,
      label: formatNameCell(nameColumn ?? "Name", label),
      filterValue: label,
    }),
  );
  const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
  const visibleRecords = records.slice((page - 1) * pageSize, page * pageSize);
  const filterColumns = filters.map(({ column }) => column);
  const canAddFilter =
    filterDraft.column &&
    filterDraft.value.trim() &&
    !filterColumns.includes(filterDraft.column);
  const isZohoSource = event?.source_type === "zoho";
  const sourceLabel = isZohoSource
    ? `Zoho form: ${event.zoho_form_name || "Zoho Form"}`
    : event?.google_sheet_auth
      ? `Google Sheets API: ${event.google_sheet_tab_name || "worksheet"}`
      : "public Google Sheet";

  function resetExploration() {
    setAnalysis(null);
    setFilters([]);
    setFilterDraft({ column: "", value: "" });
    setSearch("");
    setPage(1);
  }

  async function loadGoogleSheetTabs() {
    setGoogleSheetsError("");
    setIsLoadingGoogleTabs(true);
    try {
      const { data } = await axios.post("/api/google/spreadsheets", {
        url: sheetUrl.trim(),
      });
      setGoogleSpreadsheetTitle(data.title);
      setGoogleSheetTabs(data.sheets);
      const existingSheetId =
        event?.google_sheet_id === data.spreadsheet_id
          ? event.google_sheet_gid
          : "";
      setSelectedGoogleSheetId(
        data.sheets.some((sheet) => sheet.sheet_id === existingSheetId)
          ? existingSheetId
          : "",
      );
    } catch (error) {
      setGoogleSheetsError(
        getErrorMessage(error, "Could not load Google worksheets."),
      );
      setGoogleSheetTabs([]);
      setGoogleSpreadsheetTitle("");
      setSelectedGoogleSheetId("");
    } finally {
      setIsLoadingGoogleTabs(false);
    }
  }

  async function connectGoogleSheet(formEvent) {
    formEvent.preventDefault();
    setErrorMessage("");
    setIsConnecting(true);
    try {
      const { data } = await axios.post(
        `/api/events/${eventId}/google-sheet-api`,
        { url: sheetUrl.trim(), sheet_id: selectedGoogleSheetId },
      );
      setEvent(data.event);
      setIsChangingSource(false);
      setGoogleSheetsError("");
      resetExploration();
      setDataRevision((revision) => revision + 1);
      setSyncError("");
      setSyncMessage("Google Sheets API connected and loaded.");
    } catch (error) {
      setErrorMessage(
        getErrorMessage(error, "Could not connect the Google spreadsheet."),
      );
    } finally {
      setIsConnecting(false);
    }
  }

  async function connectZohoForm(formEvent) {
    formEvent.preventDefault();
    setErrorMessage("");
    setIsConnecting(true);
    try {
      const { data } = await axios.post(
        `/api/events/${eventId}/zoho-form`,
        { form_id: selectedZohoFormId },
      );
      setEvent(data.event);
      setIsChangingSource(false);
      resetExploration();
      setDataRevision((revision) => revision + 1);
      setSyncError("");
      setSyncMessage("Zoho form connected and loaded.");
    } catch (error) {
      setErrorMessage(
        getErrorMessage(error, "Could not connect the Zoho form."),
      );
    } finally {
      setIsConnecting(false);
    }
  }

  function authorizeZoho() {
    window.location.assign(
      `/api/zoho/authorize?event_id=${encodeURIComponent(eventId)}`,
    );
  }

  function authorizeGoogle() {
    window.location.assign(
      `/api/google/authorize?event_id=${encodeURIComponent(eventId)}`,
    );
  }

  function addFilter() {
    if (!canAddFilter) return;
    setFilters((current) => [
      ...current,
      { column: filterDraft.column, value: filterDraft.value.trim() },
    ]);
    setFilterDraft({ column: "", value: "" });
    setPage(1);
  }

  function applyChartFilter(column, value) {
    if (!column) return;
    setFilters((current) => [
      ...current.filter((filter) => filter.column !== column),
      { column, value: String(value) },
    ]);
    setPage(1);
  }

  function exportCsv() {
    if (!analysis?.records.length || attendeeColumns.length === 0) return;
    const exportRows = analysis.records.map((record) =>
      Object.fromEntries(
        attendeeColumns.map((column) => [
          column,
          formatNameCell(column, record[column]),
        ]),
      ),
    );
    const blob = new Blob([Papa.unparse(exportRows)], {
      type: "text/csv;charset=utf-8;",
    });
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = `${event?.title || "event"}-filtered-data.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  if (loadError?.eventId === eventId) {
    return (
      <main className="mx-auto max-w-4xl space-y-4">
        <p className="rounded-lg bg-red-50 p-4 text-sm text-red-700" role="alert">
          {loadError.message}
        </p>
        <Link to="/" className="text-sm font-medium text-blue-700">
          Back to events
        </Link>
      </main>
    );
  }

  if (isLoading || loadedEventId !== eventId || !event) {
    return <p className="text-sm text-gray-600">Loading event…</p>;
  }

  return (
    <main className="event-dashboard mx-auto max-w-7xl space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link to="/" className="text-sm font-medium text-blue-700 print:hidden">
            ← All events
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-950 sm:text-3xl">
            {event.title}
          </h1>
          <p className="mt-1 text-sm text-gray-600">
            {[event.event_date, event.location].filter(Boolean).join(" · ") ||
              "Event date and location not set"}
          </p>
          {event.description && (
            <p className="mt-2 max-w-3xl text-sm text-gray-600">
              {event.description}
            </p>
          )}
        </div>
        {datasetId && (
          <div className="flex flex-wrap gap-2 print:hidden">
            <button
              type="button"
              onClick={() => void syncEventData()}
              disabled={isSyncing}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-60"
            >
              {isSyncing ? "Syncing…" : "Sync now"}
            </button>
            <button
              type="button"
              onClick={() => setIsChangingSource(true)}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Change data source
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Export PDF
            </button>
          </div>
        )}
      </header>

      {errorMessage && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorMessage}
        </p>
      )}
      {!zohoStatus && zohoFormsError && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {zohoFormsError}
        </p>
      )}

      {zohoAuthResult === "connected" && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">
          Zoho authorization succeeded. Choose the form for this event.
        </p>
      )}
      {zohoAuthResult === "denied" && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800" role="alert">
          Zoho authorization was cancelled. You can try again when ready.
        </p>
      )}
      {zohoAuthResult === "error" && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          Zoho authorization failed. Check the OAuth client settings and try again.
        </p>
      )}
      {googleAuthResult === "connected" && (
        <p className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-800" role="status">
          Google authorization succeeded. Add the spreadsheet link and choose a worksheet.
        </p>
      )}
      {googleAuthResult === "denied" && (
        <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-800" role="alert">
          Google authorization was cancelled. You can try again when ready.
        </p>
      )}
      {googleAuthResult === "error" && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          Google authorization failed. Check the OAuth client settings and try again.
        </p>
      )}

      {!datasetId || isChangingSource ? (
        <section className="max-w-3xl space-y-5 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6">
          <div>
            <h2 className="text-xl font-semibold text-gray-900">
              {datasetId ? "Change event data source" : "Connect event data"}
            </h2>
            <p className="mt-1 text-sm text-gray-600">
              Connect this event to a Zoho Form or a Google spreadsheet using
              account authorization.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            {[
              ["zoho", "Zoho Forms"],
              ["google_sheet", "Google Sheets"],
            ].map(([mode, label]) => (
              <button
                type="button"
                key={mode}
                aria-pressed={connectionMode === mode}
                onClick={() => setConnectionMode(mode)}
                className={`rounded-md border px-4 py-2 text-sm font-medium ${
                  connectionMode === mode
                    ? "border-blue-700 bg-blue-50 text-blue-800"
                    : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {connectionMode === "zoho" ? (
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Zoho Forms submissions are fetched automatically every 30
                seconds while this dashboard is open. The authorized Zoho user
                must own the form.
              </p>
              {!zohoStatus ? (
                zohoFormsError ? (
                  <p className="text-sm text-red-700" role="alert">
                    {zohoFormsError}
                  </p>
                ) : (
                  <p className="text-sm text-gray-500">Checking Zoho setup…</p>
                )
              ) : !zohoStatus.configured ? (
                <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
                  {zohoStatus.configuration_error} Add the OAuth values to
                  backend/.env and restart the backend.
                </p>
              ) : !zohoStatus.connected ? (
                <button
                  type="button"
                  onClick={authorizeZoho}
                  className="rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  Authorize Zoho account
                </button>
              ) : (
                <>
                  {zohoFormsError && (
                    <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
                      {zohoFormsError}
                    </p>
                  )}
                  {isLoadingZohoForms ? (
                    <p className="text-sm text-gray-500">Loading Zoho forms…</p>
                  ) : (
                    <form onSubmit={connectZohoForm} className="space-y-3">
                      <label className="grid gap-1 text-sm font-medium text-gray-700">
                        Zoho Form
                        <select
                          required
                          value={selectedZohoFormId}
                          onChange={(formEvent) =>
                            setSelectedZohoFormId(formEvent.target.value)
                          }
                          className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
                        >
                          <option value="">Choose a form</option>
                          {zohoForms.map((form) => (
                            <option key={form.id} value={form.id}>
                              {form.display_name}
                            </option>
                          ))}
                        </select>
                      </label>
                      {zohoForms.length === 0 && !zohoFormsError && (
                        <p className="text-sm text-gray-600">
                          No forms found for this Zoho account.
                        </p>
                      )}
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="submit"
                          disabled={
                            isConnecting ||
                            !selectedZohoFormId ||
                            zohoForms.length === 0
                          }
                          className="rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isConnecting ? "Connecting…" : "Connect Zoho form"}
                        </button>
                        <button
                          type="button"
                          onClick={authorizeZoho}
                          className="rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                        >
                          Reauthorize Zoho
                        </button>
                      </div>
                    </form>
                  )}
                </>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <p className="text-sm text-gray-600">
                Google Sheets are read through the authorized account and the
                Google Sheets API. The spreadsheet can remain private; the
                authorized account must have access.
              </p>
              {!googleStatus ? (
                googleStatusError ? (
                  <p className="text-sm text-red-700" role="alert">
                    {googleStatusError}
                  </p>
                ) : (
                  <p className="text-sm text-gray-500">Checking Google setup…</p>
                )
              ) : !googleStatus.configured ? (
                <p className="rounded-md bg-amber-50 p-3 text-sm text-amber-800">
                  {googleStatus.configuration_error} Add the Google OAuth values
                  to backend/.env and restart the backend.
                </p>
              ) : !googleStatus.connected ? (
                <button
                  type="button"
                  onClick={authorizeGoogle}
                  className="rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
                >
                  Authorize Google account
                </button>
              ) : (
                <>
                  {googleSheetsError && (
                    <p className="rounded-md bg-red-50 p-3 text-sm text-red-700" role="alert">
                      {googleSheetsError}
                    </p>
                  )}
                  <form onSubmit={connectGoogleSheet} className="space-y-3">
                    <label className="grid gap-1 text-sm font-medium text-gray-700">
                      Google spreadsheet URL
                      <input
                        type="url"
                        required
                        value={sheetUrl}
                        onChange={(formEvent) => {
                          setSheetUrl(formEvent.target.value);
                          setGoogleSpreadsheetTitle("");
                          setGoogleSheetTabs([]);
                          setSelectedGoogleSheetId("");
                        }}
                        placeholder="https://docs.google.com/spreadsheets/d/..."
                        className="rounded-md border border-gray-300 px-3 py-2 font-normal"
                      />
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={loadGoogleSheetTabs}
                        disabled={isLoadingGoogleTabs || !sheetUrl.trim()}
                        className="rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                      >
                        {isLoadingGoogleTabs
                          ? "Loading worksheets…"
                          : "Load worksheets"}
                      </button>
                      <button
                        type="button"
                        onClick={authorizeGoogle}
                        className="rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                      >
                        Reauthorize Google
                      </button>
                    </div>
                    {googleSheetTabs.length > 0 && (
                      <>
                        <p className="text-sm text-gray-600">
                          Spreadsheet: {googleSpreadsheetTitle}
                        </p>
                        <label className="grid gap-1 text-sm font-medium text-gray-700">
                          Worksheet
                          <select
                            required
                            value={selectedGoogleSheetId}
                            onChange={(formEvent) =>
                              setSelectedGoogleSheetId(formEvent.target.value)
                            }
                            className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
                          >
                            <option value="">Choose a worksheet</option>
                            {googleSheetTabs.map((sheet) => (
                              <option key={sheet.sheet_id} value={sheet.sheet_id}>
                                {sheet.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button
                          type="submit"
                          disabled={isConnecting || !selectedGoogleSheetId}
                          className="rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          {isConnecting
                            ? "Connecting…"
                            : datasetId
                              ? "Update connected sheet"
                              : "Connect Google Sheet"}
                        </button>
                      </>
                    )}
                  </form>
                </>
              )}
            </div>
          )}
          {datasetId && (
            <button
              type="button"
              onClick={() => setIsChangingSource(false)}
              className="rounded-md border border-gray-300 px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
          )}
        </section>
      ) : (
        <>
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
            <span>
              Connected to {sourceLabel}. Automatically checking every 30
              seconds.
            </span>
            {event.last_synced_at && (
              <span className="text-emerald-800">
                Last checked {new Date(event.last_synced_at).toLocaleString()}
              </span>
            )}
          </section>
          {syncError && (
            <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
              Automatic sync failed: {syncError}
            </p>
          )}
          {syncMessage && (
            <p className="text-sm text-gray-600" role="status">
              {syncMessage}
            </p>
          )}

          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            {[
              ["Registrations", analysis?.filtered_records],
              ["Unique attendees", countDistinctValues(records, nameColumn)],
              ["Campuses", countDistinctValues(records, campusColumn)],
              ["Designations", countDistinctValues(records, designationColumn)],
              ["Visit days", countDistinctValues(records, dayColumn)],
            ].map(([label, value]) => (
              <article
                key={label}
                className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
              >
                <p className="text-sm text-gray-600">{label}</p>
                <p className="mt-2 text-2xl font-semibold text-gray-950">
                  {value ?? "…"}
                </p>
              </article>
            ))}
          </section>

          {analysis && missingAttendeeFields.length > 0 && (
            <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              This source does not include {missingAttendeeFields.map((field) => field.label).join(", ")}. Add the missing field{missingAttendeeFields.length > 1 ? "s" : ""} to the connected form to include it in this dashboard.
            </p>
          )}

          <section className="space-y-4">
            <div>
              <h2 className="text-xl font-semibold text-gray-900">
                Event analytics
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                A focused view of attendee names, campuses, visit days, and
                designations. Select a campus, designation, or name bar to
                filter the attendee directory.
              </p>
            </div>
            <div className="grid gap-6 xl:grid-cols-2">
              <BreakdownChart
                title="Unique attendees by day"
                description="Distinct named attendees; a multi-day registration counts on each listed day."
                data={visualizations.daily_visitors ?? []}
                color="#0ea5e9"
                valueName="Attendees"
                emptyMessage={
                  analysis
                    ? "This chart needs Name and Day of Visit fields."
                    : "Loading event analytics…"
                }
              />
              <BreakdownChart
                title="Registrations by designation"
                description="The ten most common designations in the current results."
                data={visualizations.designation_counts ?? []}
                color="#7c3aed"
                valueName="Registrations"
                emptyMessage={
                  analysis ? "No designation values available." : "Loading event analytics…"
                }
                onSelect={
                  designationColumn
                    ? (value) => applyChartFilter(designationColumn, value)
                    : undefined
                }
              />
              <BreakdownChart
                title="Registrations by campus"
                description="The ten most common campuses in the current results."
                data={visualizations.campus_counts ?? []}
                color="#0f766e"
                valueName="Registrations"
                emptyMessage={
                  analysis ? "No campus values available." : "Loading event analytics…"
                }
                onSelect={
                  campusColumn
                    ? (value) => applyChartFilter(campusColumn, value)
                    : undefined
                }
              />
              <BreakdownChart
                title="Top attendee names"
                description="The ten most frequently registered nonblank names."
                data={nameChartData}
                color="#d97706"
                valueName="Registrations"
                emptyMessage={
                  analysis ? "No attendee names available." : "Loading event analytics…"
                }
                onSelect={
                  nameColumn ? (value) => applyChartFilter(nameColumn, value) : undefined
                }
              />
            </div>
          </section>

          <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-semibold text-gray-900">Filter attendees</h2>
            <p className="mt-1 text-sm text-gray-500">
              Add exact matches for the four attendee fields. Use “(Not provided)”
              to find blank cells.
            </p>
            <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(8rem,1fr)_minmax(8rem,1fr)_auto]">
              <select
                aria-label="Filter field"
                value={filterDraft.column}
                onChange={(formEvent) =>
                  setFilterDraft((current) => ({
                    ...current,
                    column: formEvent.target.value,
                  }))
                }
                className="min-w-0 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
              >
                <option value="">Choose attendee field</option>
                {attendeeFields
                  .filter((field) => !filterColumns.includes(field.column))
                  .map((field) => (
                    <option key={field.column} value={field.column}>
                      {field.label}
                    </option>
                  ))}
              </select>
              <input
                aria-label="Filter value"
                value={filterDraft.value}
                onChange={(formEvent) =>
                  setFilterDraft((current) => ({
                    ...current,
                    value: formEvent.target.value,
                  }))
                }
                onKeyDown={(formEvent) => {
                  if (formEvent.key === "Enter") {
                    formEvent.preventDefault();
                    addFilter();
                  }
                }}
                placeholder="Exact value"
                className="min-w-0 rounded-md border border-gray-300 px-3 py-2 text-sm"
              />
              <button
                type="button"
                disabled={!canAddFilter}
                onClick={addFilter}
                className="rounded-md bg-slate-900 px-3 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Add filter
              </button>
            </div>
            {filters.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-2">
                {filters.map(({ column, value }) => (
                  <li
                    key={column}
                    className="flex items-center gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm"
                  >
                    <span className="break-words text-blue-950">
                      <strong>{attendeeFields.find((field) => field.column === column)?.label ?? column}</strong>: {value}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${column} filter`}
                      onClick={() => {
                        setFilters((current) =>
                          current.filter((filter) => filter.column !== column),
                        );
                        setPage(1);
                      }}
                      className="font-medium text-blue-700 hover:text-blue-900 print:hidden"
                    >
                      Remove
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {filters.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilters([]);
                  setPage(1);
                }}
                className="mt-3 text-sm font-medium text-blue-700 hover:text-blue-900 print:hidden"
              >
                Clear all filters
              </button>
            )}
          </section>

          <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-200 p-5">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Attendee directory
                </h2>
                <p className="mt-1 text-sm text-gray-500">
                  Showing {analysis?.filtered_records ?? "…"} matching attendee
                  records from {analysis?.total_records ?? "…"} registrations.
                </p>
              </div>
              <div className="flex flex-wrap gap-2 print:hidden">
                <input
                  type="search"
                  value={search}
                  onChange={(formEvent) => {
                    setSearch(formEvent.target.value);
                    setPage(1);
                  }}
                  placeholder="Search attendees"
                  aria-label="Search attendee fields"
                  className="rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  onClick={exportCsv}
                  disabled={!analysis?.records.length || attendeeColumns.length === 0}
                  className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Export filtered CSV
                </button>
              </div>
            </div>
            <div className="max-h-[36rem] overflow-auto registrations-scroll">
              <table className="min-w-full border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                  <tr>
                    {attendeeFields.map(({ column, label }) => (
                      <th
                        key={column}
                        scope="col"
                        className="whitespace-nowrap border-b border-gray-200 px-4 py-3 font-semibold"
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visibleRecords.map((record, rowIndex) => (
                    <tr key={`${page}-${rowIndex}`} className="hover:bg-gray-50">
                      {attendeeColumns.map((column) => (
                        <td
                          key={column}
                          className="max-w-72 px-4 py-3 text-gray-700"
                        >
                          <span className="line-clamp-2">
                            {formatNameCell(column, record[column]) ?? "—"}
                          </span>
                        </td>
                      ))}
                    </tr>
                  ))}
                  {analysis && visibleRecords.length === 0 && (
                    <tr>
                      <td
                        colSpan={Math.max(attendeeColumns.length, 1)}
                        className="px-4 py-10 text-center text-gray-500"
                      >
                        No rows match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-gray-200 px-4 py-3 text-sm text-gray-600 sm:px-5 print:hidden">
              <span>
                Page {page} of {pageCount}
              </span>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((current) => current - 1)}
                  className="rounded border border-gray-300 px-3 py-1.5 disabled:opacity-50"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={page >= pageCount}
                  onClick={() => setPage((current) => current + 1)}
                  className="rounded border border-gray-300 px-3 py-1.5 disabled:opacity-50"
                >
                  Next
                </button>
              </div>
            </div>
          </section>
        </>
      )}
    </main>
  );
}

export default EventDashboard;
