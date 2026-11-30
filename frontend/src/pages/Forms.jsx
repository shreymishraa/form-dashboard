import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { FaCheckCircle, FaExternalLinkAlt, FaWpforms } from "react-icons/fa";
import {
  edLeadershipZohoFormStorageKey,
  isPublicZohoFormUrl,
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
  ];

  return (
    <main className="min-h-screen">
      <header className="mb-8">
        <h1 className="text-3xl font-bold text-gray-800">All Forms</h1>
        <p className="mt-2 text-gray-500">
          Connect public Zoho forms and open them from this workspace.
        </p>
      </header>

      {errorMessage && (
        <p className="mb-6 rounded-lg bg-red-50 p-3 text-sm text-red-700" role="alert">
          {errorMessage}
        </p>
      )}

      <section className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
        {forms.map((form) => (
          <article
            key={form.id}
            className="flex flex-col rounded-xl border border-gray-200 bg-white p-6 shadow-sm"
          >
            <div className="mb-5 flex items-center justify-between">
              <div className="rounded-lg bg-blue-100 p-4 text-2xl text-blue-600">
                <FaWpforms />
              </div>
              <span
                className={`flex items-center gap-2 rounded-full px-3 py-1 text-sm ${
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
              </form>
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
    </main>
  );
}

export default Forms;
