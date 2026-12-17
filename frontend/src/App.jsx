import { useEffect } from "react";
import { Navigate, Route, Routes, useParams } from "react-router-dom";
import AppLayout from "./components/Navigation/AppLayout.jsx";
import AppShell from "./components/AppShell.jsx";
import { useAuth } from "./hooks/useAuth.js";
import { canReadInvoices, canScanCatalog, canWriteInvoices, isOrgAdmin } from "./lib/roles.js";
import Analytics from "./pages/Analytics.jsx";
import AuditLog from "./pages/AuditLog.jsx";
import InvoiceDetail from "./pages/InvoiceDetail.jsx";
import InvoiceUpload from "./pages/InvoiceUpload.jsx";
import InvoicesPage from "./pages/InvoicesPage.jsx";
import Landing from "./pages/Landing.jsx";
import Login from "./pages/Login.jsx";
import Register from "./pages/Register.jsx";
import MatchingOnboarding from "./pages/MatchingOnboarding.jsx";
import StoreCatalogScan from "./pages/StoreCatalogScan.jsx";
import GapDashboard from "./pages/GapDashboard.jsx";
import AccountSettings from "./pages/AccountSettings.jsx";
import Settings from "./pages/Settings.jsx";
import StoreBilling from "./pages/StoreBilling.jsx";
import ConnectedSystems from "./pages/ConnectedSystems.jsx";
import StoreDashboard from "./pages/StoreDashboard.jsx";
import StoresPage from "./pages/StoresPage.jsx";
import VerifyEmail from "./pages/VerifyEmail.jsx";
import AcceptInvite from "./pages/AcceptInvite.jsx";
import StorePicker from "./pages/StorePicker.jsx";

function SessionGate({ children }) {
  const { refresh, loading } = useAuth();
  useEffect(() => {
    refresh();
  }, [refresh]);
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-4">
        <div className="w-full max-w-sm space-y-3 text-center">
          <div className="skeleton mx-auto h-4 w-32" />
          <p className="caption">Loading Relay…</p>
        </div>
      </div>
    );
  }
  return children;
}

function Protected({ children }) {
  const { user } = useAuth();
  if (!user) return <Navigate to="/login" replace />;
  if (!user.email_verified && !user.verified) return <Navigate to="/verify" replace />;
  return children;
}

function storeIsActive(store) {
  return store?.subscription_status === "active";
}

function AdminOnly({ children }) {
  const { role } = useAuth();
  if (!isOrgAdmin(role)) return <Navigate to="/app" replace />;
  return children;
}

function CatalogScanGate({ children }) {
  const { storeId } = useParams();
  const { stores, role } = useAuth();
  const store = stores.find((s) => String(s.id) === String(storeId)) || (!storeId ? stores[0] : null);
  if (!canScanCatalog(role)) {
    return <Navigate to={store ? `/app/stores/${store.id}` : "/app"} replace />;
  }
  if (store && !storeIsActive(store)) {
    if (!isOrgAdmin(role)) {
      return <Navigate to={`/app/stores/${store.id}`} replace />;
    }
    return <Navigate to={`/stores/${store.id}/billing`} replace />;
  }
  return children;
}

function InvoiceReadGate({ children }) {
  const { role, stores } = useAuth();
  if (!canReadInvoices(role)) {
    const storeId = stores[0]?.id;
    return <Navigate to={storeId ? `/app/stores/${storeId}` : "/app/settings"} replace />;
  }
  return children;
}

function StoreUploadGate({ children }) {
  const { storeId } = useParams();
  const { stores, role } = useAuth();
  const store = stores.find((s) => String(s.id) === String(storeId)) || (!storeId ? stores[0] : null);
  if (!canWriteInvoices(role)) {
    return <Navigate to={store ? `/app/stores/${store.id}` : "/app"} replace />;
  }
  if (store && !storeIsActive(store)) {
    if (!isOrgAdmin(role)) {
      return <Navigate to={`/app/stores/${store.id}`} replace />;
    }
    return <Navigate to={`/stores/${store.id}/billing`} replace />;
  }
  return children;
}

export default function App() {
  return (
    <SessionGate>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/register" element={<Register />} />
        <Route path="/login" element={<Login />} />
        <Route path="/verify" element={<VerifyEmail />} />
        <Route path="/invite" element={<AcceptInvite />} />
        <Route
          path="/select-store"
          element={
            <Protected>
              <StorePicker />
            </Protected>
          }
        />
        <Route
          path="/stores/:storeId/billing"
          element={
            <Protected>
              <AdminOnly>
                <AppShell>
                  <main className="mx-auto max-w-6xl px-4 py-8">
                    <StoreBilling />
                  </main>
                </AppShell>
              </AdminOnly>
            </Protected>
          }
        />
        <Route
          path="/app"
          element={
            <Protected>
              <AppLayout />
            </Protected>
          }
        >
          <Route index element={<InvoiceReadGate><InvoicesPage /></InvoiceReadGate>} />
          <Route path="stores" element={<StoresPage />} />
          <Route path="stores/:storeId" element={<StoreDashboard />} />
          <Route
            path="stores/:storeId/billing"
            element={
              <AdminOnly>
                <StoreBilling />
              </AdminOnly>
            }
          />
          <Route
            path="stores/:storeId/systems"
            element={
              <AdminOnly>
                <ConnectedSystems />
              </AdminOnly>
            }
          />
          <Route
            path="stores/:storeId/scan"
            element={
              <CatalogScanGate>
                <StoreCatalogScan />
              </CatalogScanGate>
            }
          />
          <Route
            path="stores/:storeId/invoices/:invoiceId"
            element={
              <InvoiceReadGate>
                <InvoiceDetail />
              </InvoiceReadGate>
            }
          />
          <Route path="invoices" element={<InvoiceReadGate><InvoicesPage /></InvoiceReadGate>} />
          <Route
            path="upload"
            element={
              <StoreUploadGate>
                <InvoiceUpload />
              </StoreUploadGate>
            }
          />
          <Route path="analytics" element={<Analytics />} />
          <Route path="settings" element={<AccountSettings />} />
          <Route
            path="org-settings"
            element={
              <AdminOnly>
                <Settings />
              </AdminOnly>
            }
          />
          <Route
            path="gaps"
            element={
              <AdminOnly>
                <GapDashboard />
              </AdminOnly>
            }
          />
          <Route path="onboarding" element={<MatchingOnboarding />} />
          <Route
            path="audit"
            element={
              <AdminOnly>
                <AuditLog />
              </AdminOnly>
            }
          />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </SessionGate>
  );
}
