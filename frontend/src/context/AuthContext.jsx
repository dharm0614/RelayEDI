import { createContext, useContext, useEffect, useMemo, useState } from "react";
import { fetchMe, fetchStripeConfig, getToken, setToken } from "../api.js";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [usage, setUsage] = useState(null);
  const [config, setConfig] = useState(null);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    try {
      const stripe = await fetchStripeConfig();
      setConfig(stripe);
    } catch {
      setConfig(null);
    }

    if (!getToken()) {
      setUser(null);
      setUsage(null);
      setLoading(false);
      return;
    }

    try {
      const data = await fetchMe();
      setUser(data.user);
      setUsage(data.usage);
    } catch {
      setToken("");
      setUser(null);
      setUsage(null);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  function acceptSession({ token, user: nextUser }) {
    if (token) setToken(token);
    if (nextUser) setUser(nextUser);
  }

  function logout() {
    setToken("");
    setUser(null);
    setUsage(null);
  }

  const value = useMemo(
    () => ({ user, usage, config, loading, refresh, acceptSession, logout }),
    [user, usage, config, loading]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
