import { configureStore, createSlice } from "@reduxjs/toolkit";

const authSlice = createSlice({
  name: "auth",
  initialState: { user: null, token: null, role: null, accountType: null, config: null, loading: true },
  reducers: {
    setSession(state, action) {
      state.user = action.payload.user;
      state.token = action.payload.token;
      state.role = action.payload.role;
      state.accountType = action.payload.accountType || action.payload.account_type || null;
      state.loading = false;
    },
    setConfig(state, action) {
      state.config = action.payload;
    },
    clearSession(state) {
      state.user = null;
      state.token = null;
      state.role = null;
      state.accountType = null;
      state.loading = false;
    },
    setLoading(state, action) {
      state.loading = action.payload;
    },
  },
});

const orgSlice = createSlice({
  name: "org",
  initialState: { current: null, stores: [], members: [], currentStoreId: null },
  reducers: {
    setOrg(state, action) {
      state.current = action.payload;
    },
    setStores(state, action) {
      state.stores = action.payload;
      const ids = (action.payload || []).map((s) => String(s.id));
      if (!state.currentStoreId || !ids.includes(String(state.currentStoreId))) {
        state.currentStoreId = action.payload?.[0]?.id || null;
      }
    },
    setMembers(state, action) {
      state.members = action.payload;
    },
    setCurrentStore(state, action) {
      state.currentStoreId = action.payload;
    },
  },
});

const invoiceSlice = createSlice({
  name: "invoice",
  initialState: { current: null, list: [] },
  reducers: {
    setCurrent(state, action) {
      state.current = action.payload;
    },
    setList(state, action) {
      state.list = action.payload;
    },
  },
});

export const { setSession, setConfig, clearSession, setLoading } = authSlice.actions;
export const { setOrg, setStores, setMembers, setCurrentStore } = orgSlice.actions;
export const { setCurrent, setList } = invoiceSlice.actions;

export const store = configureStore({
  reducer: {
    auth: authSlice.reducer,
    org: orgSlice.reducer,
    invoice: invoiceSlice.reducer,
  },
});
