import { Link, NavLink } from "react-router-dom";
import { useAuth } from "../hooks/useAuth.js";

export default function AppShell({ children }) {
  const { user, org, stores, logout } = useAuth();
  const billingStore = stores.find((s) => s.subscription_status !== "active") || stores[0];

  return (
    <div className="min-h-screen bg-white text-ink">
      <header className="border-b border-neutral-200 bg-black text-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-4 py-4">
          <Link to={user ? "/app" : "/"} className="text-xl font-semibold tracking-tight">
            RelayEDI
          </Link>
          <nav className="btn-row flex flex-wrap items-center gap-2 text-sm">
            {user ? (
              <>
                <NavLink to="/app" className="btn btn-outline-light btn-inline">
                  Dashboard
                </NavLink>
                {billingStore ? (
                  <NavLink
                    to={`/stores/${billingStore.id}/billing`}
                    className="btn btn-outline-light btn-inline"
                  >
                    Billing
                  </NavLink>
                ) : null}
                <span className="hidden max-w-[180px] truncate text-neutral-300 sm:inline">{org?.name || user.email}</span>
                <button type="button" onClick={logout} className="btn btn-on-dark btn-inline">
                  Sign out
                </button>
              </>
            ) : (
              <>
                <NavLink to="/login" className="rounded-[6px] bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-200">
                  Sign in
                </NavLink>
                <NavLink to="/register" className="rounded-[6px] bg-white px-3 py-2 text-sm font-semibold text-black hover:bg-neutral-200">
                  Start with your first store
                </NavLink>
              </>
            )}
          </nav>
        </div>
      </header>
      {children}
    </div>
  );
}
