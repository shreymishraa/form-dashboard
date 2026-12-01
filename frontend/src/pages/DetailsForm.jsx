function DetailsForm() {
  return (
    <div className="min-h-screen bg-gray-100 p-0 sm:p-2">

      {/* Page Heading */}
      <div className="mb-6">
        <h1 className="text-xl font-bold text-gray-800 sm:text-2xl">
          Details Form
        </h1>

        <p className="mt-1 text-gray-500">
          Fill in the required information below.
        </p>
      </div>

      {/* Zoho Form */}
      <div className="overflow-hidden rounded-xl bg-white p-2 shadow-md sm:p-4">

        <iframe
          title="Details Zoho Form"
          src="https://forms.zohopublic.in/shreym803gm1/form/Details/formperma/gp1WVa3HwYLh2Wf3r2quL-XBVax1f-OeauKarq3tEWE"
          className="h-[calc(100dvh-11rem)] min-h-[550px] w-full border-0 sm:h-[650px]"
        />

      </div>

    </div>
  );
}

export default DetailsForm;
