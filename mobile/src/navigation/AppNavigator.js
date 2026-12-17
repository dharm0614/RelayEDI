import { ActivityIndicator, Text, View } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSelector } from 'react-redux';
import LoginScreen from '../screens/LoginScreen';
import RegisterScreen from '../screens/RegisterScreen';
import InvoiceScannerScreen from '../screens/InvoiceScannerScreen';
import InvoiceHistoryScreen from '../screens/InvoiceHistoryScreen';
import SettingsScreen from '../screens/SettingsScreen';
import InvoiceResultsScreen from '../screens/InvoiceResultsScreen';
import NeedsScanScreen from '../screens/NeedsScanScreen';
import CatalogScanScreen from '../screens/CatalogScanScreen';
import { canReadInvoices, canScanCatalog, canWriteInvoices } from "../lib/roles.js";
import { colors } from '../theme/tokens';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function MainTabs() {
  const role = useSelector((s) => s.auth.role);
  const canUpload = canWriteInvoices(role);
  const canRead = canReadInvoices(role);
  const canScan = canScanCatalog(role);

  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.ink,
        tabBarInactiveTintColor: colors.gray[500],
        tabBarStyle: {
          backgroundColor: colors.bg,
          borderTopColor: colors.gray[200],
          minHeight: 56,
        },
        tabBarLabelStyle: { fontSize: 12, fontWeight: '600' },
        tabBarItemStyle: { minHeight: 44 },
      }}
    >
      {canUpload ? <Tab.Screen name="Scanner" component={InvoiceScannerScreen} /> : null}
      {canScan ? <Tab.Screen name="NeedsScan" component={NeedsScanScreen} options={{ title: "Needs scan" }} /> : null}
      {canRead ? <Tab.Screen name="History" component={InvoiceHistoryScreen} /> : null}
      <Tab.Screen name="Settings" component={SettingsScreen} />
    </Tab.Navigator>
  );
}

export default function AppNavigator() {
  const token = useSelector((s) => s.auth.token);
  const loading = useSelector((s) => s.auth.loading);

  if (loading) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg }}>
        <ActivityIndicator color={colors.ink} />
        <Text style={{ marginTop: 12, color: colors.gray[500], fontSize: 12 }}>Loading Relay…</Text>
      </View>
    );
  }

  return (
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {token ? (
          <>
            <Stack.Screen name="Main" component={MainTabs} />
            <Stack.Screen
              name="InvoiceResults"
              component={InvoiceResultsScreen}
              options={{ headerShown: true, title: 'Invoice results' }}
            />
            <Stack.Screen
              name="CatalogScan"
              component={CatalogScanScreen}
              options={{ headerShown: true, title: "Catalog scan" }}
            />
          </>
        ) : (
          <>
            <Stack.Screen name="Login" component={LoginScreen} />
            <Stack.Screen name="Register" component={RegisterScreen} />
          </>
        )}
      </Stack.Navigator>
    </NavigationContainer>
  );
}
