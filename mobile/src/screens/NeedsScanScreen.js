import { useCallback, useState } from "react";
import { useFocusEffect } from "@react-navigation/native";
import { FlatList, Pressable, RefreshControl, Text, View } from "react-native";
import { useSelector } from "react-redux";
import { api } from "../api/client.js";
import { canScanCatalog } from "../lib/roles.js";
import { colors } from "../theme/tokens.js";

export default function NeedsScanScreen({ navigation }) {
  const { org, store, role } = useSelector((s) => s.auth);
  const [items, setItems] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const canScan = canScanCatalog(role);

  const load = useCallback(async () => {
    if (!org?.id || !store?.id) return;
    const data = await api.needsScan(org.id, store.id);
    setItems(data.items || []);
  }, [org?.id, store?.id]);

  useFocusEffect(
    useCallback(() => {
      load().catch(() => {});
    }, [load])
  );

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, padding: 16 }}>
      <Text style={{ fontSize: 22, fontWeight: "600", color: colors.ink }}>Needs a scan</Text>
      <Text style={{ marginTop: 6, color: colors.gray[500], fontSize: 13 }}>
        Unmatched invoice lines and harvest gaps. Scan once and it never comes back for any store on that distributor.
      </Text>
      <FlatList
        data={items}
        keyExtractor={(item) => String(item.id)}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={async () => {
              setRefreshing(true);
              try {
                await load();
              } finally {
                setRefreshing(false);
              }
            }}
          />
        }
        ListEmptyComponent={<Text style={{ marginTop: 24, color: colors.gray[500] }}>No unmatched lines.</Text>}
        renderItem={({ item }) => (
          <Pressable
            onPress={() =>
              canScan
                ? navigation.navigate("CatalogScan", {
                    invoiceItemId: item.catalog_gap_id ? undefined : item.id,
                    catalogGapId: item.catalog_gap_id || undefined,
                    name: item.item_name,
                    size: item.product_size,
                    sku: item.sku,
                  })
                : null
            }
            style={{ paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.gray[200], minHeight: 44 }}
          >
            <Text style={{ fontWeight: "600", color: colors.ink }}>{item.item_name}</Text>
            <Text style={{ color: colors.gray[500], marginTop: 4 }}>
              {item.source === "harvest_gap"
                ? `Harvest gap${item.product_size ? ` · ${item.product_size}` : ""}`
                : `${item.product_size || "no size"} · invoice ${item.invoice_number || item.invoice_id}`}
              {item.sku ? ` · item ${item.sku}` : ""}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}
