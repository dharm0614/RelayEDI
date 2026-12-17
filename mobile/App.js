import { useEffect } from "react";
import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { Provider } from "react-redux";
import NetInfo from "@react-native-community/netinfo";
import AppNavigator from "./src/navigation/AppNavigator";
import { store, restoreSession, finishLoading } from "./src/store/index";
import { flushQueue } from "./src/lib/offlineQueue";
import { api, loadPersistedSession, persistSession, setRefresh, setToken } from "./src/api/client";
import { buildSession } from "./src/lib/session";

function Bootstrap() {
  useEffect(() => {
    (async () => {
      try {
        const session = await loadPersistedSession();
        if (!session?.token) {
          store.dispatch(finishLoading());
          return;
        }
        await setToken(session.token);
        if (session.refresh_token) await setRefresh(session.refresh_token);
        try {
          const me = await api.me();
          const next = buildSession(me, session);
          await persistSession(next);
          store.dispatch(restoreSession(next));
        } catch {
          store.dispatch(restoreSession(session));
        }
      } catch {
        store.dispatch(finishLoading());
      }
    })();
  }, []);

  useEffect(() => {
    const unsub = NetInfo.addEventListener((state) => {
      if (!state.isConnected) return;
      const { token } = store.getState().auth;
      if (!token) return;
      flushQueue().catch(() => {});
    });
    return () => unsub();
  }, []);

  return (
    <>
      <StatusBar style="dark" />
      <AppNavigator />
    </>
  );
}

export default function App() {
  return (
    <Provider store={store}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <Bootstrap />
      </GestureHandlerRootView>
    </Provider>
  );
}
