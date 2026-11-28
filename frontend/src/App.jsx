import React from "react";

import {
  BrowserRouter,
  Routes,
  Route
} from "react-router-dom";

import DashboardLayout from "./layouts/DashboardLayout";

import Dashboard from "./pages/Dashboard";
import Forms from "./pages/Forms";
import DetailsForm from "./pages/DetailsForm";

function App() {

  return (

    <BrowserRouter>

      <DashboardLayout>

        <Routes>

          <Route path="/" element={<Dashboard />} />

          <Route path="/forms" element={<Forms />} />

          <Route path="/forms/details" element={<DetailsForm />} />

        </Routes>

      </DashboardLayout>

    </BrowserRouter>

  );

}

export default App;