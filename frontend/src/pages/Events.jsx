import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import axios from "axios";

function getErrorMessage(error, fallback) {
  return error.response?.data?.detail || error.message || fallback;
}

function Events() {
  const navigate = useNavigate();
  const [events, setEvents] = useState([]);
  const [form, setForm] = useState({
    title: "",
    event_date: "",
    location: "",
    description: "",
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [deletingId, setDeletingId] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    let active = true;
    axios
      .get("/api/events")
      .then(({ data }) => {
        if (!Array.isArray(data)) {
          throw new Error(
            "The events API returned an invalid response. Check VITE_API_URL in the frontend deployment.",
          );
        }
        if (active) setEvents(data);
      })
      .catch((error) => {
        if (active) {
          setErrorMessage(
            getErrorMessage(error, "Could not load your events."),
          );
        }
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  async function createEvent(event) {
    event.preventDefault();
    setErrorMessage("");
    setIsCreating(true);
    try {
      const { data } = await axios.post("/api/events", {
        ...form,
        event_date: form.event_date || null,
      });
      navigate(`/events/${data.id}`);
    } catch (error) {
      setErrorMessage(getErrorMessage(error, "Could not create the event."));
    } finally {
      setIsCreating(false);
    }
  }

  async function deleteEvent(id, title) {
    if (!window.confirm(`Are you sure you want to delete "${title}"?`)) {
      return;
    }

    setErrorMessage("");
    setDeletingId(id);
    try {
      await axios.delete(`/api/events/${id}`);
      setEvents((current) => current.filter((item) => item.id !== id));
    } catch (error) {
      setErrorMessage(getErrorMessage(error, "Could not delete the event."));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <main className="mx-auto max-w-7xl space-y-6 sm:space-y-8">
      <header>
        <h1 className="text-2xl font-bold text-gray-950 sm:text-3xl">Events</h1>
        <p className="mt-2 text-gray-600">
          Create an event, connect its Zoho Form or Google Sheet, and explore its
          registrations.
        </p>
      </header>

      {errorMessage && (
        <p className="rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorMessage}
        </p>
      )}

      <section className="grid gap-6 xl:grid-cols-[minmax(18rem,0.8fr)_minmax(0,1.5fr)]">
        <form
          onSubmit={createEvent}
          className="h-fit space-y-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-6"
        >
          <div>
            <h2 className="text-xl font-semibold text-gray-900">
              Create an event
            </h2>
            <p className="mt-1 text-sm text-gray-500">
              Create this first, then connect its data source.
            </p>
          </div>
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Event name
            <input
              required
              maxLength={200}
              value={form.title}
              onChange={(event) =>
                setForm((current) => ({ ...current, title: event.target.value }))
              }
              placeholder="Community Open Day"
              className="rounded-md border border-gray-300 px-3 py-2 font-normal"
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="grid gap-1 text-sm font-medium text-gray-700">
              Event date
              <input
                type="date"
                value={form.event_date}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    event_date: event.target.value,
                  }))
                }
                className="rounded-md border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
            <label className="grid gap-1 text-sm font-medium text-gray-700">
              Location
              <input
                maxLength={200}
                value={form.location}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    location: event.target.value,
                  }))
                }
                placeholder="Campus or venue"
                className="rounded-md border border-gray-300 px-3 py-2 font-normal"
              />
            </label>
          </div>
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Notes
            <textarea
              rows={3}
              maxLength={2000}
              value={form.description}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  description: event.target.value,
                }))
              }
              placeholder="Optional event details"
              className="resize-y rounded-md border border-gray-300 px-3 py-2 font-normal"
            />
          </label>
          <button
            type="submit"
            disabled={isCreating}
            className="w-full rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isCreating ? "Creating…" : "Create event"}
          </button>
        </form>

        <section className="space-y-4">
          <div>
            <h2 className="text-xl font-semibold text-gray-900">Your events</h2>
            <p className="mt-1 text-sm text-gray-500">
              Each event keeps its data connection and dashboard separate.
            </p>
          </div>
          {isLoading ? (
            <p className="rounded-xl border border-gray-200 bg-white p-6 text-sm text-gray-500">
              Loading events…
            </p>
          ) : events.length ? (
            <div className="grid gap-4 md:grid-cols-2">
              {events.map((item) => (
                <article
                  key={item.id}
                  className="flex flex-col rounded-xl border border-gray-200 bg-white p-5 shadow-sm"
                >
                  <div className="flex-1">
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="text-lg font-semibold text-gray-900">
                        {item.title}
                      </h3>
                      <button
                        type="button"
                        onClick={() => deleteEvent(item.id, item.title)}
                        disabled={deletingId === item.id}
                        className="rounded-md px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {deletingId === item.id ? "Deleting…" : "Delete"}
                      </button>
                    </div>
                    <p className="mt-1 text-sm text-gray-500">
                      {[item.event_date, item.location].filter(Boolean).join(" · ") ||
                        "Date and location not set"}
                    </p>
                    {item.description && (
                      <p className="mt-3 line-clamp-3 text-sm text-gray-600">
                        {item.description}
                      </p>
                    )}
                    <p className="mt-4 text-sm">
                      <span
                        className={
                          item.dataset_id
                            ? "font-medium text-emerald-700"
                            : "font-medium text-amber-700"
                        }
                      >
                        {item.dataset_id
                          ? item.source_type === "zoho"
                            ? `Zoho Form connected${item.zoho_form_name ? `: ${item.zoho_form_name}` : ""}`
                            : item.google_sheet_auth
                              ? "Google Sheet connected"
                              : "Google Sheet connected"
                          : "Source not connected"}
                      </span>
                      {item.last_synced_at && (
                        <span className="mt-1 block text-xs text-gray-500">
                          Last checked {new Date(item.last_synced_at).toLocaleString()}
                        </span>
                      )}
                    </p>
                  </div>
                  <Link
                    to={`/events/${item.id}`}
                    className="mt-5 inline-flex justify-center rounded-md bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
                  >
                    {item.dataset_id ? "Open dashboard" : "Connect source"}
                  </Link>
                </article>
              ))}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-gray-300 bg-white p-8 text-center text-sm text-gray-500">
              No events yet. Create your first event to get started.
            </p>
          )}
        </section>
      </section>
    </main>
  );
}

export default Events;
