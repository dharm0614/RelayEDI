import { useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { api } from "../api/client.js";
import { colors, inputStyle, primaryButton, type } from "../theme/tokens.js";

export default function RegisterScreen({ navigation }) {
  const [organizationName, setOrganizationName] = useState("");
  const [storeName, setStoreName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setError("");
    try {
      const data = await api.register({
        organization_name: organizationName,
        store_name: storeName || organizationName,
        email,
        password,
      });
      setResult(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={{ flex: 1, padding: 24, justifyContent: "center", backgroundColor: colors.bg }}>
      <Text style={{ ...type.page, color: colors.ink }}>Start with your first store</Text>
      {result ? (
        <Text style={{ marginTop: 16, color: colors.gray[700], fontSize: 15 }}>
          Check {result.user?.email}. Verify your email, then sign in and activate the store subscription.
        </Text>
      ) : (
        <>
          <TextInput placeholder="Business name" value={organizationName} onChangeText={setOrganizationName} style={inputStyle} />
          <TextInput placeholder="Store name" value={storeName} onChangeText={setStoreName} style={inputStyle} />
          <TextInput autoCapitalize="none" keyboardType="email-address" placeholder="Email" value={email} onChangeText={setEmail} style={inputStyle} />
          <View>
            <TextInput placeholder="Password" secureTextEntry={!show} value={password} onChangeText={setPassword} style={inputStyle} />
            <Pressable onPress={() => setShow((v) => !v)} style={{ position: "absolute", right: 8, top: 16, minHeight: 44, justifyContent: "center", paddingHorizontal: 8 }}>
              <Text style={{ fontSize: 12, fontWeight: "600" }}>{show ? "Hide" : "Show"}</Text>
            </Pressable>
          </View>
          {error ? <Text style={{ color: colors.danger, marginTop: 8, fontSize: 13 }}>{error}</Text> : null}
          <Pressable onPress={submit} disabled={busy} style={[primaryButton, busy && { opacity: 0.45 }]}>
            <Text style={{ color: "white", fontWeight: "600" }}>{busy ? "Creating…" : "Start with your first store"}</Text>
          </Pressable>
        </>
      )}
      <Pressable onPress={() => navigation.goBack()} style={{ minHeight: 44, justifyContent: "center" }}>
        <Text style={{ marginTop: 8, fontWeight: "600", color: colors.ink }}>Back to sign in</Text>
      </Pressable>
    </View>
  );
}
