import { useDispatch } from "react-redux";
import { NavLink, Navigate, Outlet, useLocation, useNavigate } from "react-router-dom";
import { endpoints } from "../../api/client.js";
import { useAuth } from "../../hooks/useAuth.js";
import { useUploadJobs } from "../../hooks/useUploadJobs.js";
import { jobStage } from "../../lib/invoiceStatus.js";
import { canReadInvoices, canScanCatalog, canWriteInvoices, isOrgAdmin } from "../../lib/roles.js";
import { setCurrentStore } from "../../store/index.js";
import ProgressSteps from "../ui/ProgressSteps.jsx";

export default function AppLayout() {
  const { user, org, role, logout, stores, currentStoreId, accept } = useAuth();
  const dispatch = useDispatch();
  const navigate = useNavigate();
  const location = useLocation();
  const jobs = useUploadJobs();
  const admin = isOrgAdmin(role);
  const canUpload = canWriteInvoices(role);
  const canRead = canReadInvoices(role);
  const canScan = canScanCatalog(role);
  const isRep = role === "rep";
  const storeId = currentStoreId || stores[0]?.id;
  const currentStore = stores.find((store) => String(store.id) === String(storeId)) || stores[0];
  const needsOnboarding = admin && Boolean(org?.id) && !org?.metadata?.matching?.completed;
  const job =
    jobs.find((item) => ["preparing", "uploading", "processing"].includes(item.status)) ||
    jobs.find((item) => item.status === "failed") ||
    jobs[jobs.length - 1];

  if (needsOnboarding && location.pathname !== "/app/onboarding") {
    return <Navigate to="/app/onboarding" replace />;
  }

  const uploadLink = storeId ? `/app/stores/${storeId}/upload` : "/app/upload";
  const links = admin
    ? [
        { to: "/app/stores", label: "My Stores" },
        ...(canUpload ? [{ to: uploadLink, label: "Invoice Upload" }] : []),
        { to: "/app", label: "Invoice History", end: true },
        { to: "/app/org-settings", label: "Catalog" },
        { to: "/app/gaps", label: "Gaps" },
        { to: "/app/settings", label: "Settings" },
      ]
    : isRep
      ? [
          { to: storeId ? `/app/stores/${storeId}` : "/app", label: "Store Dashboard" },
          ...(canScan && storeId ? [{ to: `/app/stores/${storeId}/scan`, label: "Catalog scan" }] : []),
          { to: "/app/settings", label: "Settings" },
        ]
      : [
          { to: storeId ? `/app/stores/${storeId}` : "/app", label: "Store Dashboard" },
          ...(canUpload ? [{ to: uploadLink, label: "Upload Invoice" }] : []),
          ...(canRead ? [{ to: "/app", label: "Extractions", end: true }] : []),
        ];

  const mobileLinks = isRep
    ? [
        { to: storeId ? `/app/stores/${storeId}` : "/app", label: "Store" },
        ...(canScan && storeId ? [{ to: `/app/stores/${storeId}/scan`, label: "Scan" }] : []),
        { to: "/app/settings", label: "Settings" },
      ]
    : [
        ...(admin ? [{ to: "/app/stores", label: "Stores" }] : [{ to: storeId ? `/app/stores/${storeId}` : "/app", label: "Store" }]),
        ...(canUpload ? [{ to: uploadLink, label: "Scan" }] : []),
        ...(canRead ? [{ to: "/app", label: "Invoices", end: true }] : []),
        { to: "/app/settings", label: "Settings" },
      ];

  async function switchStore(nextId) {
    if (!nextId) return;
    dispatch(setCurrentStore(Number(nextId)));
    try {
      const data = await endpoints.selectStore(Number(nextId));
      accept(data);
      dispatch(setCurrentStore(Number(nextId)));
    } catch {
      /* still navigate; store-scoped tokens may already allow this store */
    }
    navigate(`/app/stores/${nextId}`);
  }

  return (
    <div className="min-h-screen bg-white lg:pl-[240px]">
      <aside className="app-sidebar hidden lg:fixed lg:inset-y-0 lg:left-0 lg:flex lg:w-[240px] lg:flex-col">
        <div className="px-5 py-6">
          <p className="text-xs font-semibold uppercase tracking-[0.16em] text-neutral-400">Relay</p>
          <h1 className="mt-1 text-lg font-semibold">{org?.name || "Store"}</h1>
          <p className="mt-1 text-xs text-neutral-400">
            {admin ? "Owner" : role === "accountant" ? "Accountant" : role === "rep" ? "Distributor rep" : "Store manager"} · {user?.email}
          </p>
        </div>
        <div className="px-3 pb-4">
          <p className="px-2 text-xs font-semibold uppercase tracking-[0.12em] text-neutral-400">Current store</p>
          <p className="mt-1 truncate px-2 text-sm font-semibold text-white" title={currentStore?.name || "No store"}>
            {currentStore?.name || "No store selected"}
          </p>
          {stores.length > 1 ? (
            <label className="mt-2 block px-2 text-xs text-neutral-400">
              Switch store
              <select
                value={storeId || ""}
                onChange={(event) => switchStore(event.target.value)}
                className="mt-1 w-full rounded-[6px] border border-white/15 bg-white/10 px-2 text-sm text-white"
              >
                {stores.map((store) => (
                  <option key={store.id} value={store.id} className="text-ink">
                    {store.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
        </div>
        <nav className="flex flex-1 flex-col gap-1 px-3 pb-4">
          {links.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) => `app-nav-link ${isActive ? "is-active" : ""}`}
            >
              {link.label}
            </NavLink>
          ))}
          {admin && storeId ? (
            <NavLink
              to={`/stores/${storeId}/billing`}
              className={({ isActive }) => `app-nav-link ${isActive ? "is-active" : ""}`}
            >
              Billing
            </NavLink>
          ) : null}
          <button
            type="button"
            onClick={() => {
              logout();
              navigate("/");
            }}
            className="app-nav-link mt-auto text-left"
          >
            Sign out
          </button>
        </nav>
      </aside>

      <header className="sticky top-0 z-20 border-b border-neutral-200 bg-white px-4 py-3 lg:hidden">
        <p className="text-xs font-semibold uppercase tracking-[0.14em] text-neutral-500">Relay</p>
        <p className="truncate text-base font-semibold">{currentStore?.name || org?.name || "Store"}</p>
      </header>

      <main className="px-4 py-6 pb-24 lg:px-8 lg:pb-8">
        {job ? (
          <div className="card mb-4 px-4 py-3">
            <p className="text-sm font-medium">{job.message || "Reading invoice pages."}</p>
            <ProgressSteps className="mt-3" stage={jobStage(job)} failed={job.status === "failed"} />
            {job.invoiceId && job.storeId ? (
              <p className="mt-2 text-sm">
                <NavLink to={`/app/stores/${job.storeId}/invoices/${job.invoiceId}`} className="font-semibold underline">
                  Open invoice
                </NavLink>
              </p>
            ) : job.status !== "ready" && job.status !== "failed" ? (
              <p className="mt-2 text-sm">
                <NavLink to="/app" className="font-semibold underline">
                  Open invoice history
                </NavLink>
              </p>
            ) : null}
            {job.error ? <p className="field-error mt-1">{job.error}</p> : null}
          </div>
        ) : null}
        <Outlet />
      </main>

      <nav className="fixed inset-x-0 bottom-0 z-30 border-t border-neutral-200 bg-white lg:hidden">
        <div className="flex">
          {mobileLinks.map((link) => (
            <NavLink
              key={link.to}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                `flex min-h-[52px] flex-1 items-center justify-center px-2 text-xs font-semibold ${
                  isActive ? "bg-black text-white" : "text-neutral-700"
                }`
              }
            >
              {link.label}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
