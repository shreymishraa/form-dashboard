import { Link, useParams } from "react-router-dom";
import { getCustomZohoForms } from "../utils/zohoForms";

function ZohoCustomForm() {
  const { formId } = useParams();
  const form = getCustomZohoForms().find((item) => item.id === formId);

  if (!form) {
    return (
      <main className="mx-auto max-w-3xl space-y-4">
        <h1 className="text-2xl font-bold text-gray-900">Form not found</h1>
        <p className="rounded-lg bg-amber-50 p-4 text-sm text-amber-900">
          This saved form is no longer available in this browser.
        </p>
        <Link to="/forms" className="text-sm font-medium text-blue-700">
          Go to All Forms
        </Link>
      </main>
    );
  }

  return (
    <main className="space-y-5">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link to="/forms" className="text-sm font-medium text-blue-700">
            ← All Forms
          </Link>
          <h1 className="mt-2 text-2xl font-bold text-gray-900">{form.title}</h1>
        </div>
        <a
          href={form.url}
          target="_blank"
          rel="noreferrer"
          className="text-sm font-medium text-blue-700 hover:text-blue-900"
        >
          Open in Zoho
        </a>
      </header>
      <div className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm">
        <iframe
          title={`${form.title} Zoho Form`}
          src={form.url}
          loading="lazy"
          referrerPolicy="strict-origin-when-cross-origin"
          className="h-[calc(100dvh-10rem)] min-h-[600px] w-full border-0 sm:min-h-[850px]"
        />
      </div>
    </main>
  );
}

export default ZohoCustomForm;
