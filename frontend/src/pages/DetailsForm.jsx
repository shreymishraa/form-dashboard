import React from "react";

function DetailsForm() {
  return (
    <div className="min-h-screen bg-gray-100 p-6">

      {/* Page Heading */}
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800">
          Details Form
        </h1>

        <p className="mt-1 text-gray-500">
          Fill in the required information below.
        </p>
      </div>

      {/* Zoho Form */}
      <div className="overflow-hidden rounded-xl bg-white p-4 shadow-md">

        <iframe
          title="Details Zoho Form"
          src="https://forms.zohopublic.in/shreym803gm1/form/Details/formperma/gp1WVa3HwYLh2Wf3r2quL-XBVax1f-OeauKarq3tEWE"
          className="h-[650px] w-full border-0"
        />

      </div>

    </div>
  );
}

export default DetailsForm;