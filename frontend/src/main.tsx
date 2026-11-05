import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import Layout from "./components/Layout";
import { Spinner } from "./components/ui";
import "./index.css";
import Approvals from "./pages/Approvals";
import AuditLog from "./pages/AuditLog";
import Copilot from "./pages/Copilot";
import Customers from "./pages/Customers";
import Documents from "./pages/Documents";
import Fraud from "./pages/Fraud";
import Login from "./pages/Login";
import ModelQuality from "./pages/ModelQuality";
import Overview from "./pages/Overview";
import RunDetail from "./pages/RunDetail";
import Workflows from "./pages/Workflows";

function Protected({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready) return <Spinner />;
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route element={<Protected><Layout /></Protected>}>
            <Route index element={<Overview />} />
            <Route path="approvals" element={<Approvals />} />
            <Route path="workflows" element={<Workflows />} />
            <Route path="workflows/:id" element={<RunDetail />} />
            <Route path="documents" element={<Documents />} />
            <Route path="fraud" element={<Fraud />} />
            <Route path="customers" element={<Customers />} />
            <Route path="customers/:id" element={<Customers />} />
            <Route path="copilot" element={<Copilot />} />
            <Route path="audit" element={<AuditLog />} />
            <Route path="models" element={<ModelQuality />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  </StrictMode>,
);
