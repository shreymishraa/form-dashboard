import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import axios from "axios";
import Papa from "papaparse";
import { formatNameCell } from "../utils/nameFormatting";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

const pageSize = 25;

function ChartPanel({ title, description, children }) {
  return (
    <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
      <h2 className="font-semibold text-gray-900">{title}</h2>
      <p className="mt-1 text-sm text-gray-500">{description}</p>
      <div className="mt-4" style={{ height: 288 }}>
        {children}
      </div>
    </section>
  );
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
    <ChartPanel title={title} description={description}>
      {data.length === 0 ? (
        <p className="flex h-full items-center justify-center text-sm text-gray-500">
          {emptyMessage}
        </p>
      ) : (
        <ResponsiveContainer width="100%" height="100%">
          <BarChart
            data={data}
            layout="vertical"
            margin={{ left: 12, right: 20 }}
          >
            <CartesianGrid strokeDasharray="3 3" />
            <XAxis type="number" allowDecimals={false} />
            <YAxis
              type="category"
              dataKey="label"
              width={145}
              tick={{ fontSize: 11 }}
              tickFormatter={(label) =>
                label.length > 22 ? `${label.slice(0, 19)}…` : label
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
                const label = point?.filterValue ?? point?.label;
                if (onSelect && label !== undefined && label !== null) {
                  onSelect(String(label));
                }
              }}
            />
          </BarChart>
        </ResponsiveContainer>
      )}
    </ChartPanel>
  );
}

function Analytics({ datasetId }) {
  const location = useLocation();
  const [analysis, setAnalysis] = useState(null);
  const [groupBy, setGroupBy] = useState("");
  const [filterColumn, setFilterColumn] = useState(
    () => location.state?.filterColumn ?? "",
  );
  const [filterValue, setFilterValue] = useState(
    () => location.state?.filterValue ?? "",
  );
  const [duplicateColumns, setDuplicateColumns] = useState([]);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState({ column: "", ascending: true });
  const [page, setPage] = useState(1);
  const [errorMessage, setErrorMessage] = useState("");
  const [designationMergeRevision, setDesignationMergeRevision] = useState(0);

  useEffect(() => {
    if (!datasetId) return undefined;

    const updatedKey = `designation-merges-updated:${datasetId}`;
    function refreshMergedDesignations() {
      setAnalysis(null);
      setPage(1);
      setDesignationMergeRevision((revision) => revision + 1);
    }
    function handleStorage(event) {
      if (event.key !== updatedKey) return;
      refreshMergedDesignations();
    }
    function handleMergeUpdate(event) {
      if (event.detail?.datasetId !== datasetId) return;
      refreshMergedDesignations();
    }

    window.addEventListener("storage", handleStorage);
    window.addEventListener("designation-merges-updated", handleMergeUpdate);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener("designation-merges-updated", handleMergeUpdate);
    };
  }, [datasetId]);

  useEffect(() => {
    if (!datasetId) {
      return undefined;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const { data } = await axios.post(
          `/api/datasets/${datasetId}/analytics`,
          {
            group_by: groupBy || null,
            duplicate_columns: duplicateColumns,
            filter_column: filterColumn || null,
            filter_value: filterColumn ? filterValue || null : null,
            search,
          },
          { signal: controller.signal },
        );
        setAnalysis(data);
        setErrorMessage("");
        if (!groupBy && data.columns.length > 0) setGroupBy(data.columns[0]);
      } catch (error) {
        if (!axios.isCancel(error)) {
          setErrorMessage(
            error.response?.data?.detail ||
              error.message ||
              "Could not calculate analytics.",
          );
        }
      }
    }, 200);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [
    datasetId,
    groupBy,
    filterColumn,
    filterValue,
    duplicateColumns,
    search,
    designationMergeRevision,
  ]);

  const columns = analysis?.columns ?? [];
  const groupCounts = analysis?.group_counts ?? [];
  const visualizations = analysis?.visualizations ?? {};
  const filterValues = analysis?.filter_values ?? [];
  const normalizedColumns = new Map(
    columns.map((column) => [column.trim().toLowerCase(), column]),
  );
  const designationColumn =
    normalizedColumns.get("designation") ??
    normalizedColumns.get("job title") ??
    normalizedColumns.get("role");
  const campusColumn =
    normalizedColumns.get("campus") ?? normalizedColumns.get("campus name");
  const nameColumn =
    normalizedColumns.get("name") ??
    normalizedColumns.get("full name") ??
    normalizedColumns.get("participant name") ??
    normalizedColumns.get("visitor name") ??
    normalizedColumns.get("attendee name");
  const displayGroupCounts = groupCounts.map(({ label, ...item }) => ({
    ...item,
    label: formatNameCell(groupBy, label),
    filterValue: label,
  }));
  const nameChartData = (visualizations.name_counts ?? []).map(
    ({ label, ...item }) => ({
      ...item,
      label: formatNameCell(nameColumn ?? "Name", label),
      filterValue: label,
    }),
  );
  const visibleRecords = useMemo(() => {
    const records = [...(analysis?.records ?? [])];
    if (sort.column) {
      records.sort((left, right) => {
        const comparison = String(left[sort.column] ?? "").localeCompare(
          String(right[sort.column] ?? ""),
          undefined,
          { numeric: true, sensitivity: "base" },
        );
        return sort.ascending ? comparison : -comparison;
      });
    }
    return records.slice((page - 1) * pageSize, page * pageSize);
  }, [analysis, page, sort]);
  const pageCount = Math.max(
    1,
    Math.ceil((analysis?.filtered_records ?? 0) / pageSize),
  );

  function applyFilter(column, value) {
    setFilterColumn(column);
    setFilterValue(value);
    setSearch("");
    setPage(1);
  }

  function exportCsv() {
    if (!analysis?.records.length) return;
    const records = analysis.records.map((record) =>
      Object.fromEntries(
        columns.map((column) => [
          column,
          formatNameCell(column, record[column]),
        ]),
      ),
    );
    const csv = Papa.unparse(records);
    const objectUrl = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
    );
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = "filtered-dataset.csv";
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }

  if (!datasetId) {
    return (
      <main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <h1 className="text-2xl font-bold text-gray-900">Analytics</h1>
        <p className="mt-3 text-gray-600">
          Select or import a dataset on Data Imports to see its analytics.
        </p>
        <Link
          to="/imports"
          className="mt-5 inline-flex rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
        >
          Go to Data Imports
        </Link>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Data Analytics</h1>
          <p className="mt-1 text-sm text-gray-600">
            Pandas and NumPy clean, filter, group, count, and summarize the
            selected PostgreSQL dataset.
          </p>
        </div>
        <Link to="/imports" className="text-sm font-medium text-blue-700 hover:text-blue-900">
          Back to Data Imports
        </Link>
      </div>

      {errorMessage && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorMessage}
        </p>
      )}

      <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {[
          ["Total rows", analysis?.total_records],
          ["Filtered rows", analysis?.filtered_records],
          ["Unique rows", analysis?.unique_count],
          ["Duplicate rows", analysis?.duplicate_count],
          ["Missing cells", analysis?.missing_cells],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
          >
            <p className="text-sm text-gray-600">{label}</p>
            <p className="mt-2 text-2xl font-semibold text-gray-950">
              {value ?? "…"}
            </p>
          </div>
        ))}
      </section>

      <section className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-gray-900">
            Data visualizations
          </h2>
          <p className="mt-1 text-sm text-gray-500">
            Charts reflect the current search and filters. Click a designation,
            campus, or name bar to see its matching records.
          </p>
        </div>
        <div className="grid gap-6 xl:grid-cols-2">
          <BreakdownChart
            title="Unique visitors by day"
            description="Distinct named visitors; multi-day registrations count on each selected day."
            data={visualizations.daily_visitors ?? []}
            color="#0ea5e9"
            valueName="Visitors"
            emptyMessage={
              analysis
                ? "This chart needs a name field and a day-of-visiting field."
                : "Loading visualization data…"
            }
          />
          <BreakdownChart
            title="Registrations by designation"
            description="Top 10 designations by registration count."
            data={visualizations.designation_counts ?? []}
            color="#7c3aed"
            valueName="Registrations"
            emptyMessage={
              analysis ? "No designation values available." : "Loading visualization data…"
            }
            onSelect={
              designationColumn
                ? (value) => applyFilter(designationColumn, value)
                : undefined
            }
          />
          <BreakdownChart
            title="Registrations by campus"
            description="Top 10 campuses by registration count."
            data={visualizations.campus_counts ?? []}
            color="#0f766e"
            valueName="Registrations"
            emptyMessage={
              analysis ? "No campus values available." : "Loading visualization data…"
            }
            onSelect={
              campusColumn ? (value) => applyFilter(campusColumn, value) : undefined
            }
          />
          <BreakdownChart
            title="Top names by registrations"
            description="Top 10 nonblank names by registration count."
            data={nameChartData}
            color="#d97706"
            valueName="Registrations"
            emptyMessage={
              analysis ? "No name values available." : "Loading visualization data…"
            }
            onSelect={nameColumn ? (value) => applyFilter(nameColumn, value) : undefined}
          />
        </div>
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(18rem,1fr)]">
        <ChartPanel
          title="Group and count"
          description="Choose a column to visualize grouped record counts. Click a bar to filter."
        >
          <div className="mb-3">
            <label className="sr-only" htmlFor="group-by-column">
              Group by column
            </label>
            <select
              id="group-by-column"
              value={groupBy}
              onChange={(event) => {
                setGroupBy(event.target.value);
                setPage(1);
              }}
              className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Select a column</option>
              {columns.map((column) => (
                <option key={column} value={column}>
                  {column}
                </option>
              ))}
            </select>
          </div>
          <ResponsiveContainer width="100%" height="82%">
            <BarChart
              data={displayGroupCounts.slice(0, 20)}
              layout="vertical"
              margin={{ left: 12, right: 20 }}
            >
              <CartesianGrid strokeDasharray="3 3" />
              <XAxis type="number" allowDecimals={false} />
              <YAxis
                type="category"
                dataKey="label"
                width={145}
                tick={{ fontSize: 11 }}
              />
              <Tooltip />
              <Bar
                dataKey="count"
                name="Rows"
                fill="#2563eb"
                cursor="pointer"
                onClick={(datum) => {
                  const point = datum?.payload ?? datum;
                  const label = point?.filterValue ?? point?.label;
                  if (label !== undefined && label !== null) {
                    applyFilter(groupBy, String(label));
                  }
                }}
              />
            </BarChart>
          </ResponsiveContainer>
        </ChartPanel>

        <section className="rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
          <h2 className="font-semibold text-gray-900">Filter and deduplicate</h2>
          <p className="mt-1 text-sm text-gray-500">
            Select one field/value filter. Duplicate counts use the selected
            identity columns; with none selected, full rows are compared.
            Records missing a selected identity value are not treated as duplicates.
          </p>
          <div className="mt-5 grid gap-4">
            <label className="grid gap-1 text-sm font-medium text-gray-700">
              Filter column
              <select
                value={filterColumn}
                onChange={(event) => {
                  setFilterColumn(event.target.value);
                  setFilterValue("");
                  setPage(1);
                }}
                className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
              >
                <option value="">No filter</option>
                {columns.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </select>
            </label>
            {filterColumn && (
              <label className="grid gap-1 text-sm font-medium text-gray-700">
                Filter value
                <select
                  value={filterValue}
                  onChange={(event) => {
                    setFilterValue(event.target.value);
                    setPage(1);
                  }}
                  className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
                >
                  <option value="">All values</option>
                  {filterValues.map((value) => (
                    <option key={value} value={value}>
                      {formatNameCell(filterColumn, value)}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="grid gap-1 text-sm font-medium text-gray-700">
              Duplicate identity columns
              <select
                multiple
                value={duplicateColumns}
                onChange={(event) => {
                  setDuplicateColumns(
                    Array.from(event.target.selectedOptions, (option) => option.value),
                  );
                  setPage(1);
                }}
                className="min-h-28 rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
              >
                {columns.map((column) => (
                  <option key={column} value={column}>
                    {column}
                  </option>
                ))}
              </select>
              <span className="font-normal text-gray-500">
                Use Ctrl (Windows/Linux) or Command (Mac) to select multiple.
              </span>
            </label>
          </div>
        </section>
      </div>

      <section className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-gray-200 p-5">
          <div>
            <h2 className="font-semibold text-gray-900">Filtered records</h2>
            <p className="mt-1 text-sm text-gray-500">
              Showing {analysis?.filtered_records ? (page - 1) * pageSize + 1 : 0}
              {"-"}
              {Math.min(page * pageSize, analysis?.filtered_records ?? 0)} of{" "}
              {analysis?.filtered_records ?? "…"}
            </p>
          </div>
          <button
            type="button"
            onClick={exportCsv}
            disabled={!analysis?.records.length}
            className="rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Export filtered CSV
          </button>
        </div>

        <div className="grid gap-3 p-5 sm:grid-cols-2">
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Search all columns
            <input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
              }}
              placeholder="Search values"
              className="rounded-md border border-gray-300 px-3 py-2 font-normal"
            />
          </label>
        </div>

        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200 text-left text-sm">
            <thead className="bg-gray-50 text-gray-600">
              <tr>
                {columns.map((column) => (
                  <th key={column} scope="col" className="px-5 py-3">
                    <button
                      type="button"
                      onClick={() => {
                        setSort((current) => ({
                          column,
                          ascending:
                            current.column === column ? !current.ascending : true,
                        }));
                        setPage(1);
                      }}
                      className="font-semibold hover:text-gray-950"
                    >
                      {column}
                      {sort.column === column && (sort.ascending ? " ↑" : " ↓")}
                    </button>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 text-gray-800">
              {visibleRecords.map((record, index) => (
                <tr key={index}>
                  {columns.map((column) => {
                    const value = record[column];
                    const displayValue = formatNameCell(column, value);
                    return (
                      <td key={column} className="px-5 py-3">
                        {column.trim().toLowerCase() === "designation" &&
                        value != null &&
                        String(value).trim() ? (
                          <button
                            type="button"
                            onClick={() => applyFilter(column, String(value))}
                            className="font-medium text-blue-700 underline decoration-dotted underline-offset-2 hover:text-blue-900"
                          >
                            {value}
                          </button>
                        ) : (
                          displayValue ?? "Not provided"
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {analysis && visibleRecords.length === 0 && (
                <tr>
                  <td
                    colSpan={Math.max(columns.length, 1)}
                    className="px-5 py-10 text-center text-gray-500"
                  >
                    No records match these filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between border-t border-gray-200 px-5 py-4">
          <button
            type="button"
            onClick={() => setPage((current) => Math.max(1, current - 1))}
            disabled={page === 1}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            Previous
          </button>
          <span className="text-sm text-gray-600">
            Page {page} of {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage((current) => Math.min(pageCount, current + 1))}
            disabled={page >= pageCount}
            className="rounded-md border border-gray-300 px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          >
            Next
          </button>
        </div>
      </section>

      <section className="overflow-x-auto rounded-xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="font-semibold text-gray-900">Numeric summaries</h2>
        <p className="mt-1 text-sm text-gray-500">
          Calculated with NumPy over numeric values in the filtered records.
        </p>
        <table className="mt-4 min-w-full divide-y divide-gray-200 text-left text-sm">
          <thead className="bg-gray-50 text-gray-600">
            <tr>
              {["Column", "Count", "Sum", "Mean", "Median", "Min", "Max"].map(
                (heading) => (
                  <th key={heading} className="px-4 py-2 font-medium">
                    {heading}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {(analysis?.numeric_summary ?? []).map((item) => (
              <tr key={item.column}>
                <td className="px-4 py-2 font-medium">{item.column}</td>
                <td className="px-4 py-2">{item.count}</td>
                <td className="px-4 py-2">{item.sum}</td>
                <td className="px-4 py-2">{item.mean}</td>
                <td className="px-4 py-2">{item.median}</td>
                <td className="px-4 py-2">{item.min}</td>
                <td className="px-4 py-2">{item.max}</td>
              </tr>
            ))}
            {analysis && analysis.numeric_summary.length === 0 && (
              <tr>
                <td colSpan="7" className="px-4 py-5 text-center text-gray-500">
                  No numeric values in the current selection.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </section>
    </main>
  );
}

export default Analytics;
