import React from "react";

import {
  FaWpforms,
  FaUsers,
  FaCheckCircle,
  FaChartLine
} from "react-icons/fa";

function Dashboard() {

  const stats = [
    {
      title: "Total Forms",
      value: "03",
      icon: <FaWpforms />,
      color: "bg-blue-100 text-blue-600"
    },
    {
      title: "Total Responses",
      value: "694",
      icon: <FaUsers />,
      color: "bg-green-100 text-green-600"
    },
    {
      title: "Active Forms",
      value: "03",
      icon: <FaCheckCircle />,
      color: "bg-purple-100 text-purple-600"
    },
    {
      title: "Analytics",
      value: "View",
      icon: <FaChartLine />,
      color: "bg-orange-100 text-orange-600"
    }
  ];

  return (

    <div>

      {/* Heading */}
      <div className="mb-8">

        <h1 className="text-3xl font-bold text-gray-800">
          Dashboard
        </h1>

        <p className="mt-2 text-gray-500">
          Welcome to your Form Management System.
        </p>

      </div>


      {/* Statistics */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">

        {stats.map((item) => (

          <div
            key={item.title}
            className="flex items-center justify-between rounded-xl bg-white p-6 shadow-sm"
          >

            <div>

              <p className="text-sm text-gray-500">
                {item.title}
              </p>

              <h2 className="mt-2 text-3xl font-bold text-gray-800">
                {item.value}
              </h2>

            </div>

            <div className={`rounded-xl p-4 text-2xl ${item.color}`}>
              {item.icon}
            </div>

          </div>

        ))}

      </div>


      {/* Recent Forms */}
      <div className="mt-10 rounded-xl bg-white p-6 shadow-sm">

        <h2 className="mb-6 text-xl font-bold text-gray-800">
          Recent Forms
        </h2>

        <div className="space-y-4">

          {["Details", "Ed Leadership Registration", "Other Forms"].map(
            (form) => (

              <div
                key={form}
                className="flex items-center justify-between rounded-lg border p-4"
              >

                <div>

                  <h3 className="font-semibold text-gray-800">
                    {form}
                  </h3>

                  <p className="text-sm text-gray-500">
                    Zoho Forms Integration
                  </p>

                </div>

                <span className="rounded-full bg-green-100 px-4 py-1 text-sm text-green-700">
                  Active
                </span>

              </div>

            )
          )}

        </div>

      </div>

    </div>

  );

}

export default Dashboard;