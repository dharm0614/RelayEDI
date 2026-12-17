import { useCallback, useMemo, useState } from 'react';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { View, Text, StyleSheet, FlatList, RefreshControl, Alert, TextInput, Pressable } from 'react-native';
import { Swipeable } from 'react-native-gesture-handler';
import { useDispatch, useSelector } from 'react-redux';
import { api } from '../api/client';
import { setHistory } from '../store/index';

export default function InvoiceHistoryScreen() {
  const navigation = useNavigation();
  const dispatch = useDispatch();
  const { org, store, role } = useSelector((s) => s.auth);
  const history = useSelector((s) => s.invoice.history);
  const [refreshing, setRefreshing] = useState(false);
  const [search, setSearch] = useState('');
  const canWrite = role !== 'accountant';
  const orgId = org?.id || store?.org_id;

  const load = useCallback(async () => {
    if (!store || !orgId) return;
    const data = await api.listInvoices(orgId, store.id);
    dispatch(setHistory(data.invoices || []));
  }, [dispatch, store, orgId]);

  useFocusEffect(
    useCallback(() => {
      load().catch(() => {});
    }, [load]),
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return history;
    return history.filter((inv) => {
      const hay = [inv.invoice_number, inv.supplier_name, inv.supplier, inv.id, inv.status, inv.processing_status]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [history, search]);

  const remove = (inv) => {
    Alert.alert('Delete invoice', `Remove ${inv.invoice_number || inv.id}?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.deleteInvoice(orgId, store.id, inv.id);
            await load();
          } catch (e) {
            Alert.alert('Could not delete', e.message);
          }
        },
      },
    ]);
  };

  const open = (inv) => {
    navigation.navigate('InvoiceResults', { invoiceId: inv.id });
  };

  return (
    <View style={styles.wrap}>
      <Text style={styles.title}>Invoice history</Text>
      <TextInput
        value={search}
        onChangeText={setSearch}
        placeholder="Search invoice # or vendor"
        style={styles.search}
      />
      <FlatList
        data={visible}
        keyExtractor={(item) => String(item.id)}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={async () => {
            setRefreshing(true);
            try { await load(); } finally { setRefreshing(false); }
          }}
          />
        }
        ListEmptyComponent={<Text style={styles.empty}>Scan your first invoice</Text>}
        renderItem={({ item }) => (
          <Swipeable
            enabled={canWrite}
            renderRightActions={() => (
              canWrite ? <View style={styles.deleteAction}><Text style={styles.deleteText}>Delete</Text></View> : null
            )}
            onSwipeableOpen={() => canWrite && remove(item)}
          >
            <Pressable style={styles.card} onPress={() => open(item)}>
              <Text style={styles.num}>{item.invoice_number || String(item.id).slice(0, 8)}</Text>
              <Text style={styles.meta}>
                {item.supplier_name || item.supplier || 'Invoice'} · {item.item_count} lines · {item.processing_status || item.status}
              </Text>
              {item.invoice_date ? <Text style={styles.date}>{item.invoice_date}</Text> : null}
            </Pressable>
          </Swipeable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: '#FFFFFF', padding: 16 },
  title: { fontSize: 30, fontWeight: '600', color: '#0A0A0A', marginBottom: 12 },
  search: {
    backgroundColor: '#fff',
    borderRadius: 6,
    borderWidth: 1,
    borderColor: '#E5E5E5',
    paddingHorizontal: 12,
    minHeight: 44,
    marginBottom: 12,
  },
  empty: { color: '#737373', padding: 24, fontSize: 15 },
  card: { backgroundColor: '#fff', borderRadius: 8, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: '#E5E5E5' },
  num: { fontWeight: '600', color: '#0A0A0A', fontSize: 15 },
  meta: { color: '#404040', marginTop: 4, fontSize: 13 },
  date: { color: '#737373', marginTop: 2, fontSize: 12 },
  deleteAction: { backgroundColor: '#b91c1c', justifyContent: 'center', paddingHorizontal: 20, marginBottom: 10, borderRadius: 8, minHeight: 44 },
  deleteText: { color: '#fff', fontWeight: '600' },
});
