import { lazy, Suspense, useEffect, useState } from "react";
import {
  BrowserRouter,
  Routes,
  Route
} from "react-router-dom";

import DashboardLayout from "./layouts/DashboardLayout";

import Dashboard from "./pages/Dashboard";
import Events from "./pages/Events";
import Forms from "./pages/Forms";
import DetailsForm from "./pages/DetailsForm";
import ZohoEdLeadershipForm from "./pages/ZohoEdLeadershipForm";
import ZohoCustomForm from "./pages/ZohoCustomForm";

const Analytics = lazy(() => import("./pages/Analytics"));
const EventDashboard = lazy(() => import("./pages/EventDashboard"));

function App() {
  const [activeDatasetId, setActiveDatasetId] = useState(
    () => window.localStorage.getItem("activeDatasetId") ?? "",
  );

  useEffect(() => {
    if (activeDatasetId) {
      window.localStorage.setItem("activeDatasetId", activeDatasetId);
    } else {
      window.localStorage.removeItem("activeDatasetId");
    }
  }, [activeDatasetId]);

  return (
    <BrowserRouter>
      <DashboardLayout>
        <Routes>
          <Route path="/" element={<Events />} />
          <Route
            path="/events/:eventId"
            element={
              <Suspense
                fallback={
                  <p className="p-6 text-sm text-gray-600">
                    Loading event dashboard...
                  </p>
                }
              >
                <EventDashboard />
              </Suspense>
            }
          />
          <Route
            path="/imports"
            element={
              <Dashboard
                activeDatasetId={activeDatasetId}
                setActiveDatasetId={setActiveDatasetId}
              />
            }
          />

          <Route path="/forms" element={<Forms />} />

          <Route path="/forms/details" element={<DetailsForm />} />
          <Route
            path="/forms/ed-leadership"
            element={<ZohoEdLeadershipForm />}
          />
          <Route path="/forms/custom/:formId" element={<ZohoCustomForm />} />

          <Route
            path="/analytics"
            element={
              <Suspense
                fallback={
                  <p className="p-6 text-sm text-gray-600">
                    Loading analytics...
                  </p>
                }
              >
                <Analytics datasetId={activeDatasetId} />
              </Suspense>
            }
          />
        </Routes>
      </DashboardLayout>
    </BrowserRouter>
  );
}

export default App;
