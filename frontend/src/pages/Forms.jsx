import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  FaCheckCircle,
  FaExternalLinkAlt,
  FaPlus,
  FaTrash,
  FaWpforms,
} from "react-icons/fa";
import {
  edLeadershipZohoFormStorageKey,
  getCustomZohoForms,
  getHiddenDefaultZohoForms,
  isPublicZohoFormUrl,
  saveCustomZohoForms,
  saveHiddenDefaultZohoForms,
} from "../utils/zohoForms";

function Forms() {
  const navigate = useNavigate();
  const [savedZohoUrl, setSavedZohoUrl] = useState(
    () => {
      const savedUrl =
        window.localStorage.getItem(edLeadershipZohoFormStorageKey) ?? "";
      return isPublicZohoFormUrl(savedUrl) ? savedUrl : "";
    },
  );
  const [zohoUrl, setZohoUrl] = useState(savedZohoUrl);
  const [customForms, setCustomForms] = useState(() => getCustomZohoForms());
  const [hiddenDefaultForms, setHiddenDefaultForms] = useState(() =>
    getHiddenDefaultZohoForms(),
  );
  const [isAddingForm, setIsAddingForm] = useState(false);
  const [newForm, setNewForm] = useState({ title: "", url: "" });
  const [formPendingDeletion, setFormPendingDeletion] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");

  function connectLeadershipForm(event) {
    event.preventDefault();
    const url = zohoUrl.trim();
    if (!isPublicZohoFormUrl(url)) {
      setErrorMessage(
        "Enter a public Zoho form link, not a report link. The URL must contain /form/ and /formperma/.",
      );
      return;
    }

    window.localStorage.setItem(edLeadershipZohoFormStorageKey, url);
    setSavedZohoUrl(url);
    setZohoUrl(url);
    setErrorMessage("");
  }

  function addCustomForm(event) {
    event.preventDefault();
    const title = newForm.title.trim();
    const url = newForm.url.trim();
    if (!title) {
      setErrorMessage("Enter a name for the form.");
      return;
    }
    if (!isPublicZohoFormUrl(url)) {
      setErrorMessage(
        "Enter a public Zoho form link, not a report link. The URL must contain /form/ and /formperma/.",
      );
      return;
    }

    const nextForms = [
      ...customForms,
      {
        id: window.crypto?.randomUUID?.() ?? `${Date.now()}`,
        title,
        url,
      },
    ];
    saveCustomZohoForms(nextForms);
    setCustomForms(nextForms);
    setNewForm({ title: "", url: "" });
    setIsAddingForm(false);
    setErrorMessage("");
  }

  function deleteForm() {
    if (!formPendingDeletion) return;
    if (formPendingDeletion.custom) {
      const nextForms = customForms.filter(
        (form) => form.id !== formPendingDeletion.id,
      );
      saveCustomZohoForms(nextForms);
      setCustomForms(nextForms);
    } else {
      const nextHiddenForms = [...hiddenDefaultForms, formPendingDeletion.id];
      saveHiddenDefaultZohoForms(nextHiddenForms);
      setHiddenDefaultForms(nextHiddenForms);
    }
    setFormPendingDeletion(null);
  }

  function disconnectLeadershipForm() {
    window.localStorage.removeItem(edLeadershipZohoFormStorageKey);
    setSavedZohoUrl("");
    setZohoUrl("");
  }

  const forms = [
    {
      id: "details",
      title: "Details",
      description: "Enter visitor details, campus, destination and visiting day.",
      route: "/forms/details",
      connected: true,
    },
    {
      id: "ed-leadership",
      title: "Ed Leadership Registration CMS/CIS",
      description: "Registration form for educational leadership visitors.",
      route: "/forms/ed-leadership",
      connected: Boolean(savedZohoUrl),
    },
    ...customForms.map((form) => ({
      ...form,
      route: `/forms/custom/${form.id}`,
      connected: true,
      custom: true,
      description: "Connected public Zoho form.",
    })),
  ].filter((form) => form.custom || !hiddenDefaultForms.includes(form.id));

  return (
    <main className="min-h-screen">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-gray-800 sm:text-3xl">All Forms</h1>
          <p className="mt-2 text-gray-500">
            Connect public Zoho forms and open them from this workspace.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            setIsAddingForm((current) => !current);
            setErrorMessage("");
          }}
          className="inline-flex w-full items-center justify-center gap-2 rounded-md bg-blue-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-800 sm:w-auto"
        >
          <FaPlus aria-hidden="true" />
          Add form
        </button>
      </header>

      {errorMessage && (
        <p className="mb-6 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorMessage}
        </p>
      )}

      {isAddingForm && (
        <form
          onSubmit={addCustomForm}
          className="mb-6 grid gap-4 rounded-xl border border-blue-200 bg-blue-50 p-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)_auto] md:items-end"
        >
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Form name
            <input
              required
              value={newForm.title}
              onChange={(event) =>
                setNewForm((current) => ({ ...current, title: event.target.value }))
              }
              placeholder="e.g. Visitor Registration"
              className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
            />
          </label>
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            Public Zoho form URL
            <input
              required
              type="url"
              value={newForm.url}
              onChange={(event) =>
                setNewForm((current) => ({ ...current, url: event.target.value }))
              }
              placeholder="https://forms.zohopublic.com/.../form/.../formperma/..."
              className="rounded-md border border-gray-300 bg-white px-3 py-2 font-normal"
            />
          </label>
          <div className="flex gap-2">
            <button
              type="submit"
              className="rounded-md bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
            >
              Add form
            </button>
            <button
              type="button"
              onClick={() => setIsAddingForm(false)}
              className="rounded-md border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      <section className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        {forms.map((form) => (
          <article
            key={form.id}
            className="flex flex-col rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          >
            <div className="mb-5 flex items-start justify-between gap-3">
              <div className="rounded-lg bg-blue-100 p-4 text-2xl text-blue-600">
                <FaWpforms />
              </div>
              <span
                className={`max-w-[12rem] text-center flex items-center gap-2 rounded-full px-3 py-1 text-sm ${
                  form.connected
                    ? "bg-green-100 text-green-700"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {form.connected && <FaCheckCircle aria-hidden="true" />}
                {form.connected ? "Connected" : "Integration Pending"}
              </span>
            </div>

            <h2 className="mb-3 text-xl font-bold text-gray-800">{form.title}</h2>
            <p className="mb-6 text-sm leading-6 text-gray-500">
              {form.description}
            </p>

            {form.id === "ed-leadership" && (
              <form onSubmit={connectLeadershipForm} className="mb-4 space-y-2">
                <label
                  htmlFor="ed-leadership-zoho-url"
                  className="block text-sm font-medium text-gray-700"
                >
                  Public Zoho Form URL
                </label>
                <input
                  id="ed-leadership-zoho-url"
                  type="url"
                  required
                  value={zohoUrl}
                  onChange={(event) => setZohoUrl(event.target.value)}
                  placeholder="https://forms.zohopublic.com/.../form/.../formperma/..."
                  className="w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                />
                <button
                  type="submit"
                  className="w-full rounded-md border border-blue-200 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-50"
                >
                  {savedZohoUrl ? "Save Zoho form link" : "Connect Zoho form"}
                </button>
                <p className="text-xs text-gray-500">
                  Copy the public form link from Zoho Forms. This is not the
                  report link used to import submissions.
                </p>
                {savedZohoUrl && (
                  <button
                    type="button"
                    onClick={disconnectLeadershipForm}
                    className="w-full rounded-md px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
                  >
                    Disconnect form link
                  </button>
                )}
              </form>
            )}

            <button
              type="button"
              onClick={() => setFormPendingDeletion(form)}
              className="mb-4 flex w-full items-center justify-center gap-2 rounded-md border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
            >
              <FaTrash aria-hidden="true" />
              Delete form
            </button>
            {form.custom && (
              <p className="mb-4 text-xs text-gray-500">Saved in this browser.</p>
            )}

            <button
              type="button"
              onClick={() => navigate(form.route)}
              disabled={!form.connected}
              className={`mt-auto flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-medium transition ${
                form.connected
                  ? "bg-blue-600 text-white hover:bg-blue-700"
                  : "cursor-not-allowed bg-gray-200 text-gray-500"
              }`}
            >
              {form.connected ? "Open Form" : "Connect a form link first"}
              <FaExternalLinkAlt aria-hidden="true" />
            </button>
          </article>
        ))}
      </section>

      {formPendingDeletion && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-form-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4"
        >
          <div className="max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl bg-white p-4 shadow-xl sm:p-6">
            <h2 id="delete-form-title" className="text-lg font-semibold text-gray-900">
              Delete {formPendingDeletion.title}?
            </h2>
            <p className="mt-2 text-sm text-gray-600">
              This removes {formPendingDeletion.custom ? "the saved form link" : "this form card"} from this browser. It does not delete the form or its submissions in Zoho.
            </p>
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                onClick={() => setFormPendingDeletion(null)}
                className="rounded-md border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={deleteForm}
                className="rounded-md bg-red-700 px-4 py-2 text-sm font-semibold text-white hover:bg-red-800"
              >
                Delete form
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

export default Forms;
