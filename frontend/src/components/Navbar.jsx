import React from "react";
import { FaBell, FaUserCircle } from "react-icons/fa";

function Navbar() {

  return (

    <header className="flex h-16 items-center justify-between border-b bg-white px-8">

      <div>
        <h2 className="text-xl font-semibold text-gray-800">
          Admin Dashboard
        </h2>
      </div>

      <div className="flex items-center gap-6">

        <FaBell className="cursor-pointer text-xl text-gray-500" />

        <div className="flex items-center gap-2">

          <FaUserCircle className="text-3xl text-blue-600" />

          <span className="font-medium text-gray-700">
            Admin
          </span>

        </div>

      </div>

    </header>

  );

}

export default Navbar;