import { useCallback } from "react";
import { useDispatch, useSelector } from "react-redux";
import { endpoints, getRefresh, getToken, setOrgId, setRefresh, setToken } from "../api/client.js";
import {
  clearSession,
  setConfig,
  setCurrentStore,
  setLoading,
  setOrg,
  setSession,
  setStores,
} from "../store/index.js";

export function useAuth() {
  const dispatch = useDispatch();
  const auth = useSelector((s) => s.auth);
  const org = useSelector((s) => s.org.current);
  const stores = useSelector((s) => s.org.stores);
  const currentStoreId = useSelector((s) => s.org.currentStoreId);

  const accept = useCallback(
    (data) => {
      const token = data.token || data.access_token;
      setToken(token);
      if (data.refresh_token) setRefresh(data.refresh_token);
      const organization = data.organization || data.organizations?.[0];
      if (organization?.id) setOrgId(organization.id);
      dispatch(
        setSession({
          user: data.user,
          token,
          role: data.role || organization?.role,
          accountType: data.account_type,
        })
      );
      if (organization) dispatch(setOrg(organization));
      if (data.stores) dispatch(setStores(data.stores));
      if (data.store_id) dispatch(setCurrentStore(data.store_id));
    },
    [dispatch]
  );

  const refresh = useCallback(async () => {
    try {
      const cfg = await endpoints.stripeConfig().catch(() => null);
      if (cfg) dispatch(setConfig(cfg));
      if (!getToken()) {
        dispatch(clearSession());
        return;
      }
      const data = await endpoints.me();
      dispatch(
        setSession({
          user: data.user,
          token: getToken(),
          role: data.role,
          accountType: data.account_type,
        })
      );
      const organization = data.organization || data.organizations?.[0];
      let stores = data.stores || [];
      if (organization) {
        dispatch(setOrg(organization));
        setOrgId(organization.id);
        const storesRes = await endpoints.stores(organization.id);
        stores = storesRes.stores || stores;
        dispatch(setStores(stores));
      }
      if (data.store_id) dispatch(setCurrentStore(data.store_id));
      return { ...data, stores };
    } catch {
      dispatch(clearSession());
      setToken("");
      return null;
    } finally {
      dispatch(setLoading(false));
    }
  }, [dispatch]);

  const logout = useCallback(async () => {
    try {
      await endpoints.logout(getRefresh());
    } catch {
      /* local sign-out still proceeds */
    }
    setToken("");
    setRefresh("");
    setOrgId("");
    dispatch(clearSession());
    dispatch(setOrg(null));
    dispatch(setStores([]));
  }, [dispatch]);

  return {
    ...auth,
    org,
    stores,
    currentStoreId,
    accept,
    acceptSession: accept,
    refresh,
    logout,
  };
}
