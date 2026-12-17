import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { useDispatch } from "react-redux";
import { api, persistSession, setRefresh, setToken } from "../api/client.js";
import { buildSession } from "../lib/session.js";
import { setSession } from "../store/index.js";
import { colors, inputStyle, primaryButton, type } from "../theme/tokens.js";

export default function LoginScreen({ navigation }) {
  const dispatch = useDispatch();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const data = await api.login({ email, password });
      await setToken(data.token || data.access_token);
      await setRefresh(data.refresh_token || "");
      const me = await api.me();
      const stores = me.stores || (await api.stores(me.organization?.id)).stores || [];
      const session = buildSession({ ...data, ...me, stores });
      await persistSession(session);
      dispatch(setSession(session));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, padding: 24, justifyContent: "center", backgroundColor: colors.bg }}>
      <Text style={{ ...type.page, color: colors.ink }}>Relay</Text>
      <Text style={{ marginTop: 8, color: colors.gray[700], fontSize: 15 }}>Sign in to scan invoices on this store.</Text>
      <TextInput
        autoCapitalize="none"
        keyboardType="email-address"
        placeholder="Email"
        value={email}
        onChangeText={setEmail}
        style={inputStyle}
      />
      <View>
        <TextInput
          placeholder="Password"
          secureTextEntry={!show}
          value={password}
          onChangeText={setPassword}
          style={inputStyle}
        />
        <Pressable onPress={() => setShow((v) => !v)} style={{ position: "absolute", right: 8, top: 16, minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
          <Text style={{ fontSize: 12, fontWeight: "600", color: colors.ink }}>{show ? "Hide" : "Show"}</Text>
        </Pressable>
      </View>
      {error ? <Text style={{ color: colors.danger, marginTop: 8, fontSize: 13 }}>{error}</Text> : null}
      <Pressable onPress={submit} disabled={busy} style={[primaryButton, busy && { opacity: 0.45 }]}>
        <Text style={{ color: "white", fontWeight: "600" }}>{busy ? "Signing in…" : "Sign in"}</Text>
      </Pressable>
      <Pressable onPress={() => navigation.navigate("Register")} style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={{ marginTop: 8, color: colors.ink, fontWeight: "600" }}>Start with your first store</Text>
      </Pressable>
    </View>
  );
}
