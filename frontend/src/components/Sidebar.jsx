import { NavLink } from "react-router-dom";

import {
  FaCalendarAlt,
  FaHome,
  FaWpforms,
  FaChartBar,
  FaCog
} from "react-icons/fa";

function Sidebar({ isOpen, onClose }) {

  const menuItems = [
    {
      name: "Events",
      path: "/",
      icon: <FaCalendarAlt />
    },
    {
      name: "Data imports",
      path: "/imports",
      icon: <FaHome />
    },
    {
      name: "All Forms",
      path: "/forms",
      icon: <FaWpforms />
    },
    {
      name: "Analytics",
      path: "/analytics",
      icon: <FaChartBar />
    },
    {
      name: "Settings",
      path: "/settings",
      icon: <FaCog />
    }
  ];

  return (
    <>
      {isOpen && (
        <button
          type="button"
          aria-label="Close navigation menu"
          className="fixed inset-0 z-40 bg-slate-950/50 lg:hidden print:hidden"
          onClick={onClose}
        />
      )}
      <aside
        aria-label="Main navigation"
        className={`fixed inset-y-0 left-0 z-50 h-[100dvh] w-64 overflow-y-auto bg-slate-900 p-5 text-white shadow-xl transition-transform duration-200 lg:translate-x-0 lg:shadow-none print:hidden ${
          isOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >

      {/* Logo */}
      <h1 className="mb-10 text-2xl font-bold">
        Form<span className="text-blue-400">Desk</span>
      </h1>

      {/* Navigation */}
      <nav className="space-y-3">

        {menuItems.map((item) => (

          <NavLink
            key={item.name}
            to={item.path}
            end={item.path === "/" || item.path === "/imports"}
            onClick={onClose}
            className={({ isActive }) =>
              `flex items-center gap-3 rounded-lg px-4 py-3 transition ${
                isActive
                  ? "bg-blue-600 text-white"
                  : "text-gray-300 hover:bg-slate-800"
              }`
            }
          >

            {item.icon}

            <span>{item.name}</span>

          </NavLink>

        ))}

      </nav>

      </aside>
    </>
  );
}

export default Sidebar;
