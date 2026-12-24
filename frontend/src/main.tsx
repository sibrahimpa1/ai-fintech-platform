import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, HashRouter, Navigate, Route, Routes, useParams } from "react-router-dom";
import type { Run } from "./api";
import { AuthProvider, useAuth } from "./auth";
import Shell from "./components/Shell";
import { ErrorNote, Loading, ToastProvider } from "./components/ui";
import { useApi } from "./hooks";
import "./index.css";
import Customers from "./pages/Customers";
import Documents from "./pages/Documents";
import FraudPolicy from "./pages/FraudPolicy";
import Login from "./pages/Login";
import Networks from "./pages/Networks";
import Queue from "./pages/Queue";
import Settings from "./pages/Settings";

function Protected({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready) return <Loading />;
  return user ? <>{children}</> : <Navigate to="/login" replace />;
}

/** Runs used to have their own page; a run is now part of its case. */
function RunRedirect() {
  const { data, error } = useApi<Run>(`/api/workflows/${useParams().id}`);
  if (error) return <div className="p-4"><ErrorNote error={error} /></div>;
  return data ? <Navigate to={`/cases/${data.workflow}/${data.subject_id}`} replace /> : <Loading />;
}

// A static host knows only one page, so the demo keeps its route in the hash.
const Router = __DEMO__ ? HashRouter : BrowserRouter;

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AuthProvider>
      <ToastProvider>
        <Router>
          <Routes>
            <Route path="/login" element={<Login />} />
            <Route element={<Protected><Shell /></Protected>}>
              <Route index element={<Queue />} />
              <Route path="cases/:kind/:subject" element={<Queue />} />
              <Route path="networks" element={<Networks />} />
              <Route path="networks/:id" element={<Networks />} />
              <Route path="customers" element={<Customers />} />
              <Route path="customers/:id" element={<Customers />} />
              <Route path="fraud-policy" element={<FraudPolicy />} />
              <Route path="documents" element={<Documents />} />
              <Route path="documents/:tab" element={<Documents />} />
              <Route path="settings" element={<Settings />} />
              <Route path="settings/:tab" element={<Settings />} />
              <Route path="approvals" element={<Navigate to="/?view=mine" replace />} />
              <Route path="workflows" element={<Navigate to="/" replace />} />
              <Route path="workflows/:id" element={<RunRedirect />} />
              <Route path="fraud" element={<Navigate to="/?kind=aml_triage" replace />} />
              <Route path="copilot" element={<Navigate to="/documents/assistant" replace />} />
              <Route path="audit" element={<Navigate to="/settings/audit" replace />} />
              <Route path="models" element={<Navigate to="/settings/quality" replace />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Router>
      </ToastProvider>
    </AuthProvider>
  </StrictMode>,
);
