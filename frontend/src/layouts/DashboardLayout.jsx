import Sidebar from "../components/Sidebar";
import Navbar from "../components/Navbar";

function DashboardLayout({ children }) {

  return (

    <div className="min-h-screen bg-gray-100">

      <Sidebar />

      <div className="ml-64 print:ml-0">

        <Navbar />

        <main className="p-8 print:p-0">

          {children}

        </main>

      </div>

    </div>

  );

}

export default DashboardLayout;