import { NavLink } from "react-router-dom";

import {
  FaCalendarAlt,
  FaHome,
  FaWpforms,
  FaChartBar,
  FaCog
} from "react-icons/fa";

function Sidebar() {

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
    <aside className="fixed left-0 top-0 h-screen w-64 bg-slate-900 p-5 text-white print:hidden">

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
  );
}

export default Sidebar;