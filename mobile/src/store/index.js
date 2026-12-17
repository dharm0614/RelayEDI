import { configureStore, createSlice } from "@reduxjs/toolkit";

function pickStore(stores = [], org = null) {
  const list = stores || [];
  const raw = list.find((s) => s.subscription_status === "active") || list[0] || null;
  if (!raw) return null;
  return { ...raw, org_id: raw.org_id || raw.organization_id || org?.id };
}

const authSlice = createSlice({
  name: "auth",
  initialState: { user: null, org: null, store: null, stores: [], role: null, token: null, loading: true },
  reducers: {
    setSession(state, action) {
      const next = action.payload || {};
      state.user = next.user || null;
      state.org = next.org || next.organization || null;
      state.stores = next.stores || [];
      state.store = next.store || pickStore(state.stores, state.org);
      state.role = next.role || null;
      state.token = next.token || null;
      state.loading = false;
    },
    restoreSession(state, action) {
      const next = action.payload || {};
      state.user = next.user || null;
      state.org = next.org || next.organization || null;
      state.stores = next.stores || [];
      state.store = next.store || pickStore(state.stores, state.org);
      state.role = next.role || null;
      state.token = next.token || null;
      state.loading = false;
    },
    setActiveStore(state, action) {
      const raw = action.payload;
      if (!raw) return;
      state.store = { ...raw, org_id: raw.org_id || raw.organization_id || state.org?.id };
    },
    finishLoading(state) {
      state.loading = false;
    },
    logout(state) {
      state.user = null;
      state.org = null;
      state.store = null;
      state.stores = [];
      state.role = null;
      state.token = null;
      state.loading = false;
    },
  },
});

const invoiceSlice = createSlice({
  name: "invoice",
  initialState: { current: null, history: [], list: [], sort: "default" },
  reducers: {
    setCurrent(state, action) {
      state.current = action.payload;
    },
    setHistory(state, action) {
      state.history = action.payload || [];
      state.list = action.payload || [];
    },
    setList(state, action) {
      state.list = action.payload || [];
      state.history = action.payload || [];
    },
    setSort(state, action) {
      state.sort = action.payload;
    },
  },
});

const uiSlice = createSlice({
  name: "ui",
  initialState: { processing: false, flash: "off", autofocus: true, error: "", notice: "" },
  reducers: {
    setProcessing(state, action) {
      state.processing = action.payload;
    },
    setFlash(state, action) {
      state.flash = action.payload;
    },
    setAutofocus(state, action) {
      state.autofocus = action.payload;
    },
    setError(state, action) {
      state.error = action.payload || "";
    },
    setNotice(state, action) {
      state.notice = action.payload || "";
    },
  },
});

export const { setSession, restoreSession, setActiveStore, finishLoading, logout } = authSlice.actions;
export const { setCurrent, setHistory, setList, setSort } = invoiceSlice.actions;
export const { setProcessing, setFlash, setAutofocus, setError, setNotice } = uiSlice.actions;

export const store = configureStore({
  reducer: {
    auth: authSlice.reducer,
    invoice: invoiceSlice.reducer,
    ui: uiSlice.reducer,
  },
});
