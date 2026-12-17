import { useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import * as ImagePicker from "expo-image-picker";
import { useDispatch, useSelector } from "react-redux";
import NetInfo from "@react-native-community/netinfo";
import { api } from "../api/client.js";
import { captureOptions, estimateBytes } from "../lib/compress.js";
import { enqueueUpload } from "../lib/offlineQueue.js";
import { setCurrent, setError, setFlash, setAutofocus, setNotice, setProcessing } from "../store/index.js";
import ProgressSteps from "../components/ProgressSteps.js";
import { colors } from "../theme/tokens.js";

export default function InvoiceScannerScreen({ navigation }) {
  const dispatch = useDispatch();
  const cameraRef = useRef(null);
  const [permission, requestPermission] = useCameraPermissions();
  const flash = useSelector((s) => s.ui.flash);
  const autofocus = useSelector((s) => s.ui.autofocus);
  const processing = useSelector((s) => s.ui.processing);
  const error = useSelector((s) => s.ui.error);
  const notice = useSelector((s) => s.ui.notice);
  const { org, stores, store: selectedStore, role } = useSelector((s) => s.auth);
  const store = selectedStore || stores.find((s) => s.subscription_status === "active") || stores[0];
  const [quality, setQuality] = useState(0.45);
  const [capturedPages, setCapturedPages] = useState([]);

  useEffect(() => {
    if (permission && !permission.granted) requestPermission();
  }, [permission, requestPermission]);

  async function shrink(base64) {
    let q = quality;
    let payload = base64;
    while (estimateBytes(payload) > 500 * 1024 && q > 0.2) {
      q -= 0.1;
      setQuality(q);
    }
    return payload;
  }

  function addPage(base64, mediaType = "image/jpeg") {
    if (!base64) return;
    setCapturedPages((prev) => [...prev, { base64, mediaType }]);
    dispatch(setNotice(`Page ${capturedPages.length + 1} saved. Add another page or process.`));
    dispatch(setError(""));
  }

  function removePage(index) {
    setCapturedPages((prev) => prev.filter((_, i) => i !== index));
  }

  async function processPages() {
    if (!org?.id || !store?.id) {
      dispatch(setError("No store on this account."));
      return;
    }
    if (store.subscription_status !== "active") {
      dispatch(setError("Activate this store subscription before scanning."));
      return;
    }
    if (!capturedPages.length) {
      dispatch(setError("Capture at least one page."));
      return;
    }
    dispatch(setProcessing(true));
    dispatch(setError(""));
    const pages = await Promise.all(
      capturedPages.map(async (page, index) => ({
        base64: await shrink(page.base64),
        mediaType: page.mediaType || "image/jpeg",
        filename: `invoice_page${index + 1}.jpg`,
      }))
    );
    try {
      const net = await NetInfo.fetch();
      if (!net.isConnected) {
        await enqueueUpload({ orgId: org.id, storeId: store.id, files: pages });
        dispatch(setNotice("Saved offline. It will upload when you are back online."));
        return;
      }
      const data = await api.uploadMulti(org.id, store.id, pages);
      dispatch(setCurrent(data.invoice || { id: data.invoice_id, items: data.items }));
      setCapturedPages([]);
      navigation.navigate("InvoiceResults", { invoiceId: data.invoice_id || data.invoice?.id });
    } catch (err) {
      await enqueueUpload({ orgId: org.id, storeId: store.id, files: pages });
      dispatch(setError(`${err.message} Saved to the offline queue.`));
    } finally {
      dispatch(setProcessing(false));
    }
  }

  async function capture() {
    const photo = await cameraRef.current?.takePictureAsync(captureOptions(quality));
    if (photo?.base64) addPage(photo.base64);
  }

  async function pickGallery() {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ImagePicker.MediaTypeOptions.Images,
      quality,
      base64: true,
      allowsMultipleSelection: true,
    });
    if (result.canceled) return;
    for (const asset of result.assets || []) {
      if (asset.base64) addPage(asset.base64, asset.mimeType || "image/jpeg");
    }
  }

  if (role === "accountant") {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24, backgroundColor: colors.bg }}>
        <Text style={{ fontSize: 18, fontWeight: "600", color: colors.ink }}>View only</Text>
        <Text style={{ marginTop: 8, color: colors.gray[700], fontSize: 15 }}>
          Accountants can open invoice history but cannot scan or upload. Ask the account owner for upload access.
        </Text>
      </View>
    );
  }

  if (!permission?.granted) {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Text>Camera access is required to scan invoices.</Text>
        <Pressable onPress={requestPermission} style={button}>
          <Text style={{ color: "white", fontWeight: "700" }}>Allow camera</Text>
        </Pressable>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: "black" }}>
      <CameraView
        ref={cameraRef}
        style={{ flex: 1 }}
        facing="back"
        enableTorch={flash === "on"}
        autofocus={autofocus ? "on" : "off"}
      />
      <View style={{ padding: 16, backgroundColor: colors.ink }}>
        {processing ? (
          <>
            <Text style={{ color: "#fff", textAlign: "center", fontSize: 13 }}>
              Reading {capturedPages.length} page{capturedPages.length === 1 ? "" : "s"} as one invoice
            </Text>
            <ProgressSteps stage="ocr" />
          </>
        ) : null}
        {error ? <Text style={{ color: "#fecaca" }}>{error}</Text> : null}
        {notice ? <Text style={{ color: "#bbf7d0" }}>{notice}</Text> : null}
        {capturedPages.length ? (
          <Text style={{ color: "#fff", marginTop: 8 }}>
            {capturedPages.length} page{capturedPages.length === 1 ? "" : "s"} ready
          </Text>
        ) : null}
        {capturedPages.map((page, idx) => (
          <View key={`${idx}-${page.base64.slice(0, 12)}`} style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 6, minHeight: 44, alignItems: "center" }}>
            <Text style={{ color: "#fff" }}>Page {idx + 1}</Text>
            <Pressable onPress={() => removePage(idx)} style={{ minHeight: 44, justifyContent: "center" }}>
              <Text style={{ color: "#fecaca" }}>Remove</Text>
            </Pressable>
          </View>
        ))}
        <View style={{ flexDirection: "row", justifyContent: "space-between", marginTop: 12 }}>
          <Pressable onPress={() => dispatch(setFlash(flash === "on" ? "off" : "on"))} style={chip}>
            <Text style={chipText}>Flash {flash}</Text>
          </Pressable>
          <Pressable onPress={() => dispatch(setAutofocus(!autofocus))} style={chip}>
            <Text style={chipText}>Focus {autofocus ? "on" : "off"}</Text>
          </Pressable>
          <Pressable onPress={pickGallery} style={chip}>
            <Text style={chipText}>Gallery</Text>
          </Pressable>
        </View>
        <Pressable onPress={capture} disabled={processing} style={[button, { marginTop: 12, backgroundColor: colors.gray[800] }]}>
          <Text style={{ color: "white", fontWeight: "600", fontSize: 16 }}>Add another page</Text>
        </Pressable>
        <Pressable
          onPress={processPages}
          disabled={processing || capturedPages.length === 0}
          style={[button, { marginTop: 12, opacity: capturedPages.length ? 1 : 0.5 }]}
        >
          <Text style={{ color: "white", fontWeight: "800", fontSize: 16 }}>
            {processing ? "READING…" : `Process ${capturedPages.length} page${capturedPages.length === 1 ? "" : "s"}`}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}

const button = { backgroundColor: colors.ink, borderRadius: 6, padding: 14, alignItems: "center", minHeight: 44 };
const chip = { borderColor: colors.gray[400], borderWidth: 1, borderRadius: 6, paddingHorizontal: 10, minHeight: 44, justifyContent: "center" };
const chipText = { color: "#fff", fontSize: 12, fontWeight: "600" };
