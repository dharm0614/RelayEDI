import { useEffect, useMemo, useState } from "react";
import { Linking, Pressable, ScrollView, Share, Text, TextInput, View } from "react-native";
import * as Clipboard from "expo-clipboard";
import * as FileSystem from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import * as Sharing from "expo-sharing";
import { useDispatch, useSelector } from "react-redux";
import { api } from "../api/client.js";
import { setCurrent, setSort } from "../store/index.js";
import ProgressSteps from "../components/ProgressSteps.js";

function money(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? n.toFixed(digits) : (0).toFixed(digits);
}

function candidateHint(candidate) {
  const note = String(candidate?.note || "").trim();
  if (!note || /size not in database/i.test(note)) return "";
  return note;
}

function nearMatches(item) {
  return (item?.candidates || []).filter((row) => Number(row?.confidence) >= 0.8 && row?.upc).slice(0, 1);
}

export default function InvoiceResultsScreen({ route }) {
  const dispatch = useDispatch();
  const invoice = useSelector((s) => s.invoice.current);
  const sort = useSelector((s) => s.invoice.sort);
  const { org, store, role } = useSelector((s) => s.auth);
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [supplierName, setSupplierName] = useState("");
  const [emailTo, setEmailTo] = useState("");
  const invoiceId = route?.params?.invoiceId;
  const canWrite = role !== "accountant";

  useEffect(() => {
    if (!invoiceId || !org?.id || !store?.id) return undefined;
    let cancelled = false;
    let timer = null;
    function load() {
      api
        .invoice(org.id, store.id, invoiceId)
        .then((data) => {
          if (cancelled) return;
          dispatch(setCurrent(data.invoice));
          setSupplierName(data.invoice.supplier_name || data.invoice.supplier || "");
          if (data.invoice.processing_status === "processing") {
            setMsg("Reading invoice pages.");
            timer = setTimeout(load, 2000);
        } else if (data.invoice.processing_status === "failed") {
            setErr(
              /aborted due to timeout|the operation was aborted/i.test(data.invoice.processing_error || "")
                ? "Those pages took too long to read. Wait a moment and try again, one photo at a time if the invoice has several pages."
                : data.invoice.processing_error || "Could not read those pages."
            );
          } else {
            setMsg("");
          }
        })
        .catch((e) => {
          if (!cancelled) setErr(e.message);
        });
    }
    load();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [dispatch, invoiceId, org?.id, store?.id]);

  const items = useMemo(() => {
    const list = [...(invoice?.items || [])];
    if (sort === "upc") list.sort((a, b) => String(a.matched_upc || "").localeCompare(String(b.matched_upc || "")));
    if (sort === "category") list.sort((a, b) => String(a.category || "").localeCompare(String(b.category || "")));
    return list;
  }, [invoice, sort]);

  async function saveUpc(item, upc) {
    try {
      const storeId = invoice.store_id || store?.id;
      const data = await api.correct(org.id, storeId, invoice.id, item.id, upc);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg("Saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function scanBarcode(item, upc) {
    try {
      const data = await api.barcodeCorrection(org.id, invoice.id, item.id, upc);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg(
        data.promoted
          ? "Saved to the shared catalog after 3 store confirmations."
          : "Saved from barcode scan."
      );
    } catch (e) {
      setErr(e.message);
    }
  }

  async function saveItem(item, patch) {
    try {
      const storeId = invoice.store_id || store?.id;
      const data = await api.patchItem(org.id, storeId, invoice.id, item.id, patch);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg("Saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function savePricing(item, patch) {
    try {
      const storeId = invoice.store_id || store?.id;
      const data = await api.correctPricing(org.id, storeId, invoice.id, item.id, patch);
      dispatch(setCurrent({ ...invoice, items: data.items }));
      setMsg("Pricing saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function saveSupplier() {
    const current = invoice.supplier_name || invoice.supplier || "";
    if (supplierName === current) return;
    try {
      const storeId = invoice.store_id || store?.id;
      const data = await api.updateInvoice(org.id, storeId, invoice.id, { supplier_name: supplierName });
      dispatch(setCurrent(data.invoice));
      setMsg("Supplier saved.");
    } catch (e) {
      setErr(e.message);
    }
  }

  async function addPages() {
    try {
      const picked = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsMultipleSelection: true,
        quality: 0.7,
        base64: true,
      });
      if (picked.canceled || !picked.assets?.length) return;
      setBusy(true);
      const storeId = invoice.store_id || store?.id;
      const files = picked.assets.map((asset, index) => ({
        base64: asset.base64,
        mediaType: asset.mimeType || "image/jpeg",
        filename: `invoice_page${index + 1}.jpg`,
      }));
      const last = await api.appendPageFiles(org.id, storeId, invoice.id, files);
      if (last?.invoice) dispatch(setCurrent(last.invoice));
      setMsg(`Added ${picked.assets.length} file${picked.assets.length === 1 ? "" : "s"}.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function csvText() {
    const storeId = invoice.store_id || store?.id;
    return api.exportCsv(org.id, storeId, invoice.id);
  }

  async function abcText() {
    const storeId = invoice.store_id || store?.id;
    const vendor = String(invoice.supplier_name || invoice.supplier || "")
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, "")
      .slice(0, 6);
    return api.exportAbc(org.id, storeId, invoice.id, vendor);
  }

  async function downloadTextFile({ text, filename, mimeType }) {
    const path = `${FileSystem.cacheDirectory}${filename}`;
    await FileSystem.writeAsStringAsync(path, text);
    if (await Sharing.isAvailableAsync()) {
      await Sharing.shareAsync(path, { mimeType, UTI: "public.plain-text" });
    } else {
      await Share.share({ message: text });
    }
  }

  async function rematchUpcs() {
    try {
      setBusy(true);
      const storeId = invoice.store_id || store?.id;
      const data = await api.rematchInvoice(org.id, storeId, invoice.id);
      if (data?.invoice) dispatch(setCurrent(data.invoice));
      setMsg(`Rematched ${data?.matched || 0} of ${data?.total || 0} lines.`);
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendEdiEmail() {
    const address = emailTo.trim();
    if (!address) {
      setErr("Enter a recipient email.");
      return;
    }
    try {
      setBusy(true);
      const storeId = invoice.store_id || store?.id;
      const data = await api.emailEdi(org.id, storeId, invoice.id, address);
      setMsg(data.message || `EDI emailed to ${address}.`);
      setErr("");
    } catch (e) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function shareCsv(mode) {
    try {
      const csv = await csvText();
      if (mode === "clipboard") {
        await Clipboard.setStringAsync(csv);
        setMsg("CSV copied.");
        return;
      }
      if (mode === "whatsapp") {
        await Linking.openURL(`whatsapp://send?text=${encodeURIComponent(csv.slice(0, 1800))}`);
        return;
      }
      await downloadTextFile({ text: csv, filename: `invoice-${invoice.id}.csv`, mimeType: "text/csv" });
    } catch (e) {
      setErr(e.message);
    }
  }

  if (!invoice) {
    return (
      <View style={{ flex: 1, justifyContent: "center", padding: 24 }}>
        <Text>Scan an invoice to see matches.</Text>
      </View>
    );
  }

  return (
    <ScrollView style={{ flex: 1, backgroundColor: "#FFFFFF" }} contentContainerStyle={{ padding: 16 }}>
      <Text style={{ fontSize: 12, fontWeight: "600", color: "#737373", textTransform: "uppercase" }}>Invoice details</Text>
      <TextInput
        value={supplierName}
        onChangeText={setSupplierName}
        onEndEditing={saveSupplier}
        style={{ marginTop: 8, fontSize: 22, fontWeight: "700", backgroundColor: "white", borderRadius: 10, padding: 8 }}
      />
      <Text style={{ color: "#5c5348", marginTop: 8 }}>{invoice.supplier_address || "Address not on invoice"}</Text>
      <Text style={{ color: "#5c5348", marginTop: 4 }}>Invoice # {invoice.invoice_number || "—"}</Text>
      <Text style={{ color: "#5c5348" }}>Date {invoice.invoice_date || "—"}</Text>
      <Text style={{ color: "#5c5348" }}>PO # {invoice.po_number || "—"}</Text>
      <Text style={{ color: "#5c5348" }}>Payment terms {invoice.payment_terms || "—"}</Text>
      {invoice.supplier_phone ? <Text style={{ color: "#5c5348" }}>Phone {invoice.supplier_phone}</Text> : null}
      {invoice.notes ? <Text style={{ color: "#5c5348", marginTop: 4 }}>{invoice.notes}</Text> : null}

      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 12 }}>
        {["default", "upc", "category"].map((key) => (
          <Pressable key={key} onPress={() => dispatch(setSort(key))} style={[chip, sort === key && { backgroundColor: "#0A0A0A" }]}>
            <Text style={{ color: sort === key ? "white" : "#0A0A0A", textTransform: "capitalize" }}>By {key}</Text>
          </Pressable>
        ))}
      </View>
      {invoice.processing_status === "processing" ? (
        <View style={{ marginTop: 12, marginBottom: 8 }}>
          <Text style={{ fontSize: 13, color: "#0A0A0A" }}>Reading invoice pages.</Text>
          <ProgressSteps stage={(invoice.items || []).length ? "upc" : "ocr"} />
        </View>
      ) : null}
      {err ? <Text style={{ color: "#b91c1c", marginTop: 8 }}>{err}</Text> : null}
      {msg ? <Text style={{ color: "#15803d", marginTop: 8 }}>{msg}</Text> : null}
      {canWrite ? (
        <>
          <Pressable onPress={addPages} style={button} disabled={busy}>
            <Text style={{ color: "white", fontWeight: "700" }}>{busy ? "Adding files…" : "Add files to this invoice"}</Text>
          </Pressable>
          <Pressable onPress={rematchUpcs} style={button} disabled={busy}>
            <Text style={{ color: "white", fontWeight: "700" }}>{busy ? "Working…" : "Rematch barcodes"}</Text>
          </Pressable>
        </>
      ) : null}
      <View style={sheetHead}>
        <Text style={[sheetCell, { flex: 2, fontWeight: "700" }]}>Product</Text>
        <Text style={[sheetCell, { width: 58, fontWeight: "700" }]}>Size</Text>
        <Text style={[sheetCell, { width: 44, fontWeight: "700" }]}>Qty</Text>
        <Text style={[sheetCell, { width: 64, fontWeight: "700" }]}>Unit $</Text>
      </View>
      {items.map((item) => (
        <View key={item.id} style={{ marginTop: 6 }}>
        <View style={sheetRow}>
          <TextInput
            defaultValue={item.product_name || item.item_name || ""}
            onEndEditing={(e) => {
              const next = e.nativeEvent.text.trim();
              if (next && next !== (item.product_name || item.item_name || "")) saveItem(item, { item_name: next });
            }}
            style={[sheetInput, { flex: 2 }]}
          />
          <TextInput
            defaultValue={item.product_size || ""}
            placeholder="—"
            onEndEditing={(e) => {
              const next = e.nativeEvent.text.trim();
              if (next !== (item.product_size || "")) saveItem(item, { product_size: next });
            }}
            style={[sheetInput, { width: 58 }]}
          />
          <Text style={[sheetCell, { width: 44 }]}>{item.quantity_of_cases ?? item.quantity}</Text>
          <TextInput
            defaultValue={money(item.per_unit_price, 4)}
            keyboardType="decimal-pad"
            onEndEditing={(e) => {
              const next = Number(e.nativeEvent.text);
              if (Number.isFinite(next) && next !== Number(item.per_unit_price)) savePricing(item, { per_unit_price: next });
            }}
            style={[sheetInput, { width: 64 }]}
          />
          <TextInput
            defaultValue={item.matched_upc || ""}
            placeholder="UPC"
            onEndEditing={(e) => {
              if (e.nativeEvent.text !== (item.matched_upc || "")) saveUpc(item, e.nativeEvent.text);
            }}
            style={[sheetInput, { flex: 1, minWidth: 90 }]}
          />
        </View>
        {item.matched_upc && item.match_note ? (
          <Text style={{ color: "#737373", fontSize: 12, paddingHorizontal: 8, paddingBottom: 4 }}>{item.match_note}</Text>
        ) : null}
        {!item.matched_upc ? (
          <View style={{ paddingHorizontal: 8, paddingBottom: 8 }}>
            <Text style={{ color: "#b45309", fontSize: 12, fontWeight: "700" }}>Missing from catalog</Text>
            {nearMatches(item).map((candidate) => (
              <Pressable
                key={`${item.id}-${candidate.upc}`}
                onPress={() => saveUpc(item, candidate.upc)}
                style={{ marginTop: 4, borderWidth: 1, borderColor: "#E5E5E5", borderRadius: 8, padding: 8, backgroundColor: "#fff" }}
              >
                <Text style={{ fontSize: 12, fontWeight: "600" }}>
                  Near match {candidate.item_name} {candidate.size || ""} ({Math.round((candidate.confidence || 0) * 100)}%)
                </Text>
                {candidateHint(candidate) ? (
                  <Text style={{ fontSize: 11, color: "#b45309" }}>{candidateHint(candidate)}</Text>
                ) : null}
              </Pressable>
            ))}
            <TextInput
              placeholder="Scan barcode"
              onEndEditing={(e) => {
                const upc = e.nativeEvent.text.trim();
                if (upc) scanBarcode(item, upc);
              }}
              style={[sheetInput, { marginTop: 6 }]}
            />
            {(item.gap_candidates || []).filter((row) => row?.upc).length ? (
              <View style={{ marginTop: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: "600" }}>Search online</Text>
                {(item.gap_candidates || [])
                  .filter((row) => row?.upc)
                  .slice(0, 5)
                  .map((hit) => (
                    <Pressable
                      key={`${item.id}-web-${hit.upc}`}
                      onPress={() => scanBarcode(item, hit.upc)}
                      style={{ marginTop: 4, borderWidth: 1, borderColor: "#e5e5e5", borderRadius: 8, padding: 8, backgroundColor: "white" }}
                    >
                      <Text style={{ fontSize: 12, fontFamily: "monospace" }}>{hit.upc}</Text>
                      <Text style={{ fontSize: 12 }}>{hit.item_name || "Confirm this barcode"}</Text>
                    </Pressable>
                  ))}
              </View>
            ) : (
              <Text style={{ color: "#737373", fontSize: 12, marginTop: 4 }}>Search online: no published barcode found yet.</Text>
            )}
            <Text style={{ color: "#737373", fontSize: 12, marginTop: 4 }}>
              {item.gap_status === "catalog_requested"
                ? "Pending resolution. A catalog request was sent to the brand."
                : "Pending resolution. This line will fill in when a barcode is found or scanned."}
            </Text>
          </View>
        ) : null}
        </View>
      ))}
      <View style={{ marginTop: 16, backgroundColor: "white", borderRadius: 16, padding: 14 }}>
        <Text>Subtotal ${money(invoice.subtotal)}</Text>
        <Text style={{ marginTop: 4 }}>Tax ${money(invoice.tax_amount)}</Text>
        <Text style={{ marginTop: 8, fontWeight: "700" }}>Total ${money(invoice.total_amount)}</Text>
      </View>
      <Pressable onPress={() => shareCsv("files")} style={button}>
        <Text style={{ color: "white", fontWeight: "700" }}>Download CSV</Text>
      </Pressable>
      <Pressable
        onPress={async () => {
          try {
            const storeId = invoice.store_id || store?.id;
            const edi = await api.exportEdi(org.id, storeId, invoice.id);
            await downloadTextFile({
              text: edi,
              filename: `invoice-${invoice.invoice_number || invoice.id}.edi`,
              mimeType: "application/edi-x12",
            });
            setMsg("EDI 810 ready.");
          } catch (e) {
            setErr(e.message);
          }
        }}
        style={button}
      >
        <Text style={{ color: "white", fontWeight: "700" }}>Download EDI 810</Text>
      </Pressable>
      <Pressable
        onPress={async () => {
          try {
            const abc = await abcText();
            await downloadTextFile({
              text: abc,
              filename: `invoice-${invoice.invoice_number || invoice.id}.abc.txt`,
              mimeType: "text/plain",
            });
            setMsg("ABC store file ready.");
          } catch (e) {
            setErr(e.message);
          }
        }}
        style={button}
      >
        <Text style={{ color: "white", fontWeight: "700" }}>Download ABC store file</Text>
      </Pressable>
      {canWrite ? (
        <View style={{ marginTop: 12, backgroundColor: "white", borderRadius: 16, padding: 14 }}>
          <Text style={{ fontWeight: "700", color: "#0A0A0A" }}>Email EDI</Text>
          <Text style={{ color: "#5c5348", marginTop: 4, fontSize: 12 }}>Sends the ABC store file to the address you type.</Text>
          <TextInput
            autoCapitalize="none"
            keyboardType="email-address"
            placeholder="Recipient email"
            value={emailTo}
            onChangeText={setEmailTo}
            style={[sheetInput, { marginTop: 8 }]}
          />
          <Pressable onPress={sendEdiEmail} style={[button, { marginTop: 10 }]} disabled={busy}>
            <Text style={{ color: "white", fontWeight: "700" }}>{busy ? "Emailing EDI…" : "Email EDI"}</Text>
          </Pressable>
        </View>
      ) : null}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
        <Pressable onPress={() => shareCsv("whatsapp")} style={chip}><Text>WhatsApp</Text></Pressable>
        <Pressable onPress={() => shareCsv("clipboard")} style={chip}><Text>Clipboard</Text></Pressable>
        <Pressable onPress={() => shareCsv("files")} style={chip}><Text>Files</Text></Pressable>
      </View>
    </ScrollView>
  );
}

const chip = { borderWidth: 1, borderColor: "#E5E5E5", borderRadius: 6, paddingHorizontal: 10, minHeight: 44, justifyContent: "center", backgroundColor: "white" };
const button = { marginTop: 16, backgroundColor: "#0A0A0A", borderRadius: 6, padding: 14, alignItems: "center", minHeight: 44 };
const sheetHead = { marginTop: 12, flexDirection: "row", gap: 6, paddingHorizontal: 4 };
const sheetRow = { marginTop: 6, backgroundColor: "white", borderRadius: 8, padding: 8, flexDirection: "row", flexWrap: "wrap", gap: 6, alignItems: "center", borderWidth: 1, borderColor: "#E5E5E5" };
const sheetCell = { fontSize: 12, color: "#404040", fontVariant: ["tabular-nums"] };
const sheetInput = { borderWidth: 1, borderColor: "#E5E5E5", borderRadius: 6, padding: 6, backgroundColor: "#FFFFFF", fontSize: 12, minHeight: 40 };
