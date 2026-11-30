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
  const [groupBy, setGroupBy] = useState("");
  const [filters, setFilters] = useState([]);
  const [filterDraft, setFilterDraft] = useState({ column: "", value: "" });
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [dataRevision, setDataRevision] = useState(0);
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
          setGroupBy("");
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
          group_by: groupBy || null,
          filters: filtersForRequest,
          search,
        },
        { signal: controller.signal },
      )
      .then(({ data }) => {
        setAnalysis(data);
        setErrorMessage("");
        if (!groupBy && data.columns.length > 0) setGroupBy(data.columns[0]);
      })
      .catch((error) => {
        if (!axios.isCancel(error)) {
          setErrorMessage(
            getErrorMessage(error, "Could not calculate event analytics."),
          );
        }
      });

    return () => controller.abort();
  }, [datasetId, dataRevision, filtersForRequest, groupBy, search]);

  const columns = analysis?.columns ?? [];
  const records = analysis?.records ?? [];
  const pageCount = Math.max(1, Math.ceil(records.length / pageSize));
  const visibleRecords = records.slice((page - 1) * pageSize, page * pageSize);
  const groupCounts = (analysis?.group_counts ?? []).slice(0, 20);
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
  const fieldLabel = isZohoSource ? "form field" : "sheet column";

  function resetExploration() {
    setAnalysis(null);
    setGroupBy("");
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

  function selectChartValue(value) {
    if (!groupBy) return;
    setFilters((current) => [
      ...current.filter((filter) => filter.column !== groupBy),
      { column: groupBy, value: String(value) },
    ]);
    setPage(1);
  }

  function exportCsv() {
    if (!analysis?.records.length) return;
    const exportRows = analysis.records.map((record) =>
      Object.fromEntries(
        columns.map((column) => [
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
          <h1 className="mt-2 text-3xl font-bold text-gray-950">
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
        <section className="max-w-3xl space-y-5 rounded-xl border border-gray-200 bg-white p-6 shadow-sm">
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
              ["Registrations", analysis?.total_records],
              ["Filtered records", analysis?.filtered_records],
              ["Unique rows", analysis?.unique_count],
              ["Duplicate rows", analysis?.duplicate_count],
              ["Missing cells", analysis?.missing_cells],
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

          <section className="grid gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(18rem,0.8fr)]">
            <article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="text-lg font-semibold text-gray-900">
                    Explore any field
                  </h2>
                  <p className="mt-1 text-sm text-gray-500">
                    Choose a {fieldLabel} to group records. Select a bar to
                    drill down into its matching rows.
                  </p>
                </div>
                <label className="grid gap-1 text-xs font-medium text-gray-600 print:hidden">
                  Group by
                  <select
                    value={groupBy}
                    onChange={(formEvent) => {
                      setGroupBy(formEvent.target.value);
                      setPage(1);
                    }}
                    className="min-w-48 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-normal"
                  >
                    {columns.map((column) => (
                      <option key={column} value={column}>
                        {column}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {groupCounts.length ? (
                <div className="mt-4 h-80 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={groupCounts}
                      layout="vertical"
                      margin={{ top: 4, right: 24, bottom: 4, left: 12 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" />
                      <XAxis type="number" allowDecimals={false} />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={150}
                        tick={{ fontSize: 11 }}
                      />
                      <Tooltip />
                      <Bar
                        dataKey="count"
                        name="Registrations"
                        fill="#2563eb"
                        cursor="pointer"
                        onClick={(datum) => {
                          const point = datum?.payload ?? datum;
                          if (point?.label !== undefined) {
                            selectChartValue(point.label);
                          }
                        }}
                      />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              ) : (
                <p className="mt-6 text-sm text-gray-500">
                  {analysis ? "No values to chart for this selection." : "Loading chart…"}
                </p>
              )}
            </article>

            <article className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
              <h2 className="text-lg font-semibold text-gray-900">
                Drill-down filters
              </h2>
              <p className="mt-1 text-sm text-gray-500">
                Add exact matches for any {fieldLabel}s. Use “(Not provided)”
                to find blank cells.
              </p>
              <div className="mt-4 grid gap-2 sm:grid-cols-[minmax(8rem,1fr)_minmax(8rem,1fr)_auto] xl:grid-cols-1">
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
                  <option value="">Choose field</option>
                  {columns
                    .filter((column) => !filterColumns.includes(column))
                    .map((column) => (
                      <option key={column} value={column}>
                        {column}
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
                  Add
                </button>
              </div>
              {filters.length > 0 && (
                <ul className="mt-4 space-y-2">
                  {filters.map(({ column, value }) => (
                    <li
                      key={column}
                      className="flex items-center justify-between gap-2 rounded-md bg-blue-50 px-3 py-2 text-sm"
                    >
                      <span className="min-w-0 break-words text-blue-950">
                        <strong>{column}</strong>: {value}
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
                        className="shrink-0 font-medium text-blue-700 hover:text-blue-900 print:hidden"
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
            </article>
          </section>

          <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-200 p-5">
              <div>
                <h2 className="text-lg font-semibold text-gray-900">
                  Event registrations
                </h2>
                <p className="mt-1 text-sm text-gray-500">
                  Showing {analysis?.filtered_records ?? "…"} matching rows from{" "}
                  {analysis?.total_records ?? "…"} registrations.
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
                  placeholder="Search every field"
                  aria-label="Search every field"
                  className="rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  onClick={exportCsv}
                  disabled={!analysis?.records.length}
                  className="rounded-md border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  Export filtered CSV
                </button>
              </div>
            </div>
            {analysis?.numeric_summary?.length > 0 && (
              <details open className="border-b border-gray-200 px-5 py-3">
                <summary className="cursor-pointer text-sm font-semibold text-gray-800">
                  Numeric summaries
                </summary>
                <div className="mt-3 overflow-x-auto">
                  <table className="min-w-full text-left text-xs">
                    <thead className="text-gray-500">
                      <tr>
                        {["Field", "Count", "Sum", "Mean", "Median", "Min", "Max"].map(
                          (label) => (
                            <th key={label} className="px-3 py-2 font-medium">
                              {label}
                            </th>
                          ),
                        )}
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.numeric_summary.map((summary) => (
                        <tr key={summary.column} className="border-t border-gray-100">
                          <td className="px-3 py-2 font-medium">{summary.column}</td>
                          {[
                            summary.count,
                            summary.sum,
                            summary.mean,
                            summary.median,
                            summary.min,
                            summary.max,
                          ].map((value, index) => (
                            <td key={`${summary.column}-${index}`} className="px-3 py-2">
                              {typeof value === "number"
                                ? Number(value.toFixed(2)).toLocaleString()
                                : value}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            )}
            <div className="max-h-[36rem] overflow-auto registrations-scroll">
              <table className="min-w-full border-collapse text-left text-sm">
                <thead className="sticky top-0 bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                  <tr>
                    {columns.map((column) => (
                      <th
                        key={column}
                        scope="col"
                        className="whitespace-nowrap border-b border-gray-200 px-4 py-3 font-semibold"
                      >
                        {column}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {visibleRecords.map((record, rowIndex) => (
                    <tr key={`${page}-${rowIndex}`} className="hover:bg-gray-50">
                      {columns.map((column) => (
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
                        colSpan={Math.max(columns.length, 1)}
                        className="px-4 py-10 text-center text-gray-500"
                      >
                        No rows match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex items-center justify-between border-t border-gray-200 px-5 py-3 text-sm text-gray-600 print:hidden">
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
