import { FaBars, FaBell, FaUserCircle } from "react-icons/fa";

function Navbar({ onMenuClick }) {

  return (

    <header className="flex h-16 items-center justify-between border-b bg-white px-4 sm:px-6 lg:px-8 print:hidden">
      <button
        type="button"
        aria-label="Open navigation menu"
        onClick={onMenuClick}
        className="rounded-md p-2 text-gray-700 hover:bg-gray-100 lg:hidden"
      >
        <FaBars aria-hidden="true" />
      </button>

      <div>
        <h2 className="text-base font-semibold text-gray-800 sm:text-xl">
          Admin Dashboard
        </h2>
      </div>

      <div className="flex items-center gap-3 sm:gap-6">

        <FaBell className="cursor-pointer text-xl text-gray-500" />

        <div className="flex items-center gap-2">

          <FaUserCircle className="text-3xl text-blue-600" />

          <span className="hidden font-medium text-gray-700 sm:inline">
            Admin
          </span>

        </div>

      </div>

    </header>

  );

}

export default Navbar;
