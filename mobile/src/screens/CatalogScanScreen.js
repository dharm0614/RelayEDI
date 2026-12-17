import { useEffect, useRef, useState } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useSelector } from "react-redux";
import { api } from "../api/client.js";
import { colors } from "../theme/tokens.js";

export default function CatalogScanScreen({ navigation, route }) {
  const cameraRef = useRef(null);
  const [permission, requestPermission] = useCameraPermissions();
  const { org, store } = useSelector((s) => s.auth);
  const prefill = route.params || {};
  const [step, setStep] = useState(prefill.barcode ? "photo" : "barcode");
  const [barcode, setBarcode] = useState(prefill.barcode || "");
  const [photo, setPhoto] = useState("");
  const [brand, setBrand] = useState("");
  const [name, setName] = useState(prefill.name || "");
  const [size, setSize] = useState(prefill.size || "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (permission && !permission.granted) requestPermission();
  }, [permission, requestPermission]);

  async function snap() {
    const shot = await cameraRef.current?.takePictureAsync({ base64: true, quality: 0.5 });
    if (!shot?.base64) return;
    setPhoto(shot.base64);
    setBusy(true);
    setErr("");
    try {
      const data = await api.previewCatalogScan(org.id, store.id, {
        barcode,
        photo: shot.base64,
        invoice_item_id: prefill.invoiceItemId,
      });
      const preview = data.preview || {};
      if (preview.gtin) setBarcode(preview.gtin);
      setBrand(preview.brand || "");
      setName(preview.product_name || name);
      setSize(preview.size || size);
      setStep("confirm");
    } catch (e) {
      setErr(e.message);
      setStep("confirm");
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    setBusy(true);
    setErr("");
    try {
      await api.confirmCatalogScan(org.id, store.id, {
        barcode,
        brand,
        product_name: name,
        size,
        sku: prefill.sku,
        photo,
        invoice_item_id: prefill.invoiceItemId,
        catalog_gap_id: prefill.catalogGapId,
      });
      navigation.navigate("NeedsScan");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!permission?.granted) {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24, backgroundColor: colors.bg }}>
        <Text>Camera access is required to scan packages.</Text>
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      {step !== "confirm" ? (
        <CameraView
          ref={cameraRef}
          style={{ flex: 1 }}
          facing="back"
          barcodeScannerSettings={step === "barcode" ? { barcodeTypes: ["ean13", "ean8", "upc_a", "upc_e"] } : undefined}
          onBarcodeScanned={
            step === "barcode"
              ? ({ data }) => {
                  setBarcode(String(data || "").replace(/\D/g, ""));
                  setStep("photo");
                }
              : undefined
          }
        />
      ) : (
        <View style={{ padding: 16, gap: 10 }}>
          <Text style={{ fontSize: 20, fontWeight: "600" }}>Confirm package</Text>
          <TextInput value={barcode} onChangeText={setBarcode} placeholder="GTIN" style={input} />
          <TextInput value={brand} onChangeText={setBrand} placeholder="Brand" style={input} />
          <TextInput value={name} onChangeText={setName} placeholder="Product name" style={input} />
          <TextInput value={size} onChangeText={setSize} placeholder="Size" style={input} />
        </View>
      )}
      {err ? <Text style={{ color: colors.danger, padding: 12 }}>{err}</Text> : null}
      <View style={{ padding: 16, gap: 8 }}>
        {step === "barcode" ? <Text style={{ textAlign: "center" }}>Point at the barcode</Text> : null}
        {step === "photo" ? (
          <Pressable onPress={snap} style={btn}>
            <Text style={btnText}>{busy ? "Reading…" : "Capture front photo"}</Text>
          </Pressable>
        ) : null}
        {step === "confirm" ? (
          <Pressable onPress={confirm} style={btn}>
            <Text style={btnText}>{busy ? "Saving…" : "Confirm and next"}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const input = {
  borderWidth: 1,
  borderColor: colors.gray[200],
  borderRadius: 8,
  padding: 12,
  minHeight: 44,
};
const btn = { backgroundColor: colors.ink, borderRadius: 8, padding: 14, minHeight: 44 };
const btnText = { color: "#fff", textAlign: "center", fontWeight: "600" };
