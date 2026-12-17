import { useEffect, useState } from "react";
import { View, Text, StyleSheet, ScrollView, Pressable, Alert } from "react-native";
import { useDispatch, useSelector } from "react-redux";
import { api, clearSessionStorage, getRefresh, persistSession, setToken } from "../api/client.js";
import { buildSession } from "../lib/session.js";
import { canReadInvoices } from "../lib/roles.js";
import { logout, setActiveStore, setSession } from "../store/index.js";

export default function SettingsScreen() {
  const dispatch = useDispatch();
  const auth = useSelector((s) => s.auth);
  const { user, org, store, stores, role } = auth;
  const [billing, setBilling] = useState(null);
  const [keys, setKeys] = useState([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!store || !org) return;
    if (canReadInvoices(role)) {
      api.storeBilling(store.id).then(setBilling).catch(() => setBilling(null));
      api.listKeys(org.id).then((d) => setKeys(d.keys || [])).catch(() => setKeys([]));
    }
  }, [org, store, role]);

  async function switchStore(next) {
    if (!next || String(next.id) === String(store?.id)) return;
    setBusy(true);
    try {
      const data = await api.selectStore(next.id);
      if (data.token || data.access_token) await setToken(data.token || data.access_token);
      const session = buildSession(data, { ...auth, store: next, storeId: next.id });
      await persistSession(session);
      dispatch(setSession(session));
    } catch {
      dispatch(setActiveStore(next));
      await persistSession({ ...auth, store: { ...next, org_id: next.org_id || org?.id } });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView style={styles.wrap} contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
      <Text style={styles.title}>Settings</Text>
      <View style={styles.card}>
        <Text style={styles.label}>Account</Text>
        <Text style={styles.value}>{user?.email}</Text>
        <Text style={styles.meta}>{user?.full_name || user?.name}</Text>
        {role ? <Text style={styles.meta}>{role === "accountant" ? "Accountant" : role}</Text> : null}
      </View>
      <View style={styles.card}>
        <Text style={styles.label}>Store</Text>
        <Text style={styles.value}>{store?.name || "No store yet"}</Text>
        <Text style={styles.meta}>{org?.name}</Text>
        {stores.length
          ? stores.map((item) => (
              <Pressable
                key={item.id}
                onPress={() => switchStore(item)}
                disabled={busy}
                style={[styles.storeChip, String(item.id) === String(store?.id) && styles.storeChipOn]}
              >
                <Text style={String(item.id) === String(store?.id) ? styles.storeChipOnText : styles.storeChipText}>
                  {item.name}
                  {item.subscription_status === "active" ? "" : " · inactive"}
                </Text>
              </Pressable>
            ))
          : null}
      </View>
      {canReadInvoices(role) ? (
      <View style={styles.card}>
        <Text style={styles.label}>Subscription</Text>
        <Text style={styles.value}>{billing?.subscription_status || store?.subscription_status || "inactive"}</Text>
        <Text style={styles.meta}>$100/month per store · download CSV, download EDI, or email EDI</Text>
      </View>
      ) : null}
      {canReadInvoices(role) ? (
      <View style={styles.card}>
        <Text style={styles.label}>API keys</Text>
        {keys.length === 0 ? (
          <Text style={styles.meta}>No keys yet. Create one on the web dashboard.</Text>
        ) : (
          keys.map((k) => (
            <Text key={k.id} style={styles.value}>
              {k.name} · {k.key_prefix}…
            </Text>
          ))
        )}
      </View>
      ) : null}
      <Pressable
        style={styles.out}
        onPress={() => {
          Alert.alert("Log out", "Sign out of Relay?", [
            { text: "Cancel", style: "cancel" },
            {
              text: "Log out",
              style: "destructive",
              onPress: async () => {
                try {
                  await api.logout(await getRefresh());
                } catch {
                  /* local sign-out still proceeds */
                }
                await clearSessionStorage();
                dispatch(logout());
              },
            },
          ]);
        }}
      >
        <Text style={styles.outText}>Log out</Text>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: "#FFFFFF" },
  title: { fontSize: 30, fontWeight: "600", color: "#0A0A0A", marginBottom: 12 },
  card: { backgroundColor: "#fff", borderRadius: 8, padding: 16, marginBottom: 12, borderWidth: 1, borderColor: "#E5E5E5" },
  label: { fontSize: 12, fontWeight: "600", color: "#737373", textTransform: "uppercase" },
  value: { fontSize: 16, fontWeight: "600", color: "#0A0A0A", marginTop: 6 },
  meta: { color: "#404040", marginTop: 4, fontSize: 13 },
  storeChip: {
    marginTop: 8,
    borderWidth: 1,
    borderColor: "#E5E5E5",
    borderRadius: 6,
    paddingHorizontal: 12,
    minHeight: 44,
    justifyContent: "center",
  },
  storeChipOn: { backgroundColor: "#0A0A0A", borderColor: "#0A0A0A" },
  storeChipText: { color: "#0A0A0A", fontWeight: "600" },
  storeChipOnText: { color: "#fff", fontWeight: "600" },
  out: { backgroundColor: "#0A0A0A", borderRadius: 6, padding: 16, alignItems: "center", marginTop: 8, minHeight: 44 },
  outText: { color: "#fff", fontWeight: "600" },
});
