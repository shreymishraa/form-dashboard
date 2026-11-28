import React from "react";
import { useNavigate } from "react-router-dom";

import {
FaWpforms,
FaExternalLinkAlt,
FaCheckCircle
} from "react-icons/fa";

function Forms() {

const navigate = useNavigate();

const forms = [
{
id: 1,
title: "Details",
description: "Enter visitor details, campus, destination and visiting day.",
status: "Active",
route: "/forms/details"
},
{
id: 2,
title: "Ed Leadership Registration CMS/CIS",
description: "Registration form for educational leadership visitors.",
status: "Active",
route: null
}
];

return (

<div className="min-h-screen">
  {/* Heading */}
  <div className="mb-8">
    <h1 className="text-3xl font-bold text-gray-800">
      All Forms
    </h1>
    <p className="mt-2 text-gray-500">
      Manage and access your Zoho Forms.
    </p>
  </div>
  {/* Form Cards */}
  <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-3">
    {forms.map((form) => (
      <div
        key={form.id}
        className="rounded-xl border border-gray-200 bg-white p-6 shadow-sm transition hover:-translate-y-1 hover:shadow-lg"
      >
        {/* Icon */}
        <div className="mb-5 flex items-center justify-between">
          <div className="rounded-lg bg-blue-100 p-4 text-2xl text-blue-600">
            <FaWpforms />
          </div>
          <span className="flex items-center gap-2 rounded-full bg-green-100 px-3 py-1 text-sm text-green-700">
            <FaCheckCircle />
            {form.status}
          </span>
        </div>
        {/* Form Information */}
        <h2 className="mb-3 text-xl font-bold text-gray-800">
          {form.title}
        </h2>
        <p className="mb-6 text-sm leading-6 text-gray-500">
          {form.description}
        </p>
        {/* Button */}
        <button
          onClick={() => {
            if (form.route) {
              navigate(form.route);
            }
          }}
          disabled={!form.route}
          className={`flex w-full items-center justify-center gap-2 rounded-lg px-4 py-3 font-medium transition ${
            form.route
              ? "bg-blue-600 text-white hover:bg-blue-700"
              : "cursor-not-allowed bg-gray-200 text-gray-500"
          }`}
        >
          {form.route ? "Open Form" : "Integration Pending"}
          <FaExternalLinkAlt />
        </button>
      </div>
    ))}
  </div>
</div>

);

}

export default Forms;
