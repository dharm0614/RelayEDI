# Relay mobile

Expo app for iOS and Android. Same JWT, same PostgreSQL, same invoice API as the web dashboard.

## Run

```bash
cp .env.example .env
# EXPO_PUBLIC_API_BASE_URL=http://127.0.0.1:3001
# or your Railway origin
npm install
npx expo start
```

Tabs: **Scanner** · **History** · **Settings**

- Scanner: live camera, CAPTURE, gallery, flash, focus. Photos compress toward 500KB and upload as base64.
- Offline: failed or offline captures queue in AsyncStorage and flush when NetInfo reports a connection.
- Results: supplier header plus case quantity, units per case, case cost, and per-unit price. Edit supplier, UPC, or pricing. Download CSV, download EDI, or email EDI. WhatsApp, clipboard, and Files still share CSV.
- History: tap to re-open, swipe to delete.
- Settings: account, store, $100/month subscription status, API keys, logout.

## Store builds

Requires an Expo account plus App Store / Google Play credentials. From this directory:

```bash
npx eas build --platform ios --auto-submit
npx eas build --platform android --auto-submit
```

Set `EXPO_PUBLIC_API_BASE_URL` and `EXPO_PUBLIC_STRIPE_PUBLISHABLE_KEY` in EAS secrets or `eas.json`.
