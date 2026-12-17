# RelayEDI Mobile ↔ Browser Audit

Audit date: 2026-09-04  
Scope: React Native app in `mobile/` and browser app in `frontend/`, sharing `backend/`.

Legend: **Yes** = present and wired, **Partial** = exists with gaps, **No** = missing.

## 1. Feature parity matrix

| Feature | Browser | Mobile | Notes |
|---|---|---|---|
| Sign up (org + first store) | Yes | Yes | Both call `/api/v1/auth/register`. Mobile does not auto sign-in after verify. |
| Sign in (email/password) | Yes | Yes | |
| Email verification | Yes | Partial | Mobile tells the user to verify, then sign in. No in-app verify screen. |
| Multi-store picker | Yes | Yes (this change) | Web: sidebar + `/select-store`. Mobile: Settings store list. |
| Session persistence | Yes | Yes (this change) | Web `localStorage`. Mobile SecureStore + `GET /me` on launch. |
| Refresh-token rotation | Yes (this change) | Yes (this change) | 401 retries refresh on both clients. |
| Logout + server revoke | Yes | Yes (this change) | Mobile previously cleared local tokens only. |
| Password reset | No | No | No backend route. |
| Store list | Yes | Partial | Mobile shows current store + switcher, not a full stores admin page. |
| Switch stores | Yes (this change) | Yes (this change) | Web now calls `select-store` and updates `currentStoreId`. Mobile uploads now use the selected store, not the first active store. |
| Store settings | Yes | No | Name/address/POS live on web Store Dashboard. |
| Role enforcement (manager vs owner vs accountant) | Yes (this change) | Yes (this change) | Accountant upload was reachable on web via `/app/upload`. Now gated. Mobile hides Scanner for accountants. |
| Invite store managers | Yes | No | Email invite is web-only. |
| Billing display ($100/store) | Yes | Partial | Mobile shows status, no Stripe checkout. |
| Stripe subscribe/cancel | Yes | No | |
| Upload invoice (camera) | Yes | Yes | |
| Upload invoice (files/PDF) | Yes | Partial | Mobile gallery images only. No PDF picker. |
| OCR + preview before export | Yes | Yes | Shared backend. |
| Multi-item / multi-page | Yes | Yes | |
| Unsupported format errors | Yes | Partial | Mobile assumes JPEG/PNG from camera/gallery. |
| Upload/processing progress | Yes | Yes | Web job banner; mobile scanner + results poll. |
| Download ABC (website EDI) | Yes | Yes | Web “Download EDI” is ABC. Mobile has separate ABC + X12 buttons. |
| Download X12 4010 | Partial | Yes | `/export/edi` unused by web UI. |
| Email EDI (Resend, ABC attachment) | Yes | Yes (this change) | Mobile used `mailto:` with X12 in the body. Now `POST .../email-edi`. |
| Recipient address entry | Yes | Yes (this change) | |
| Custom domain From (`relayedi.com`) | Yes | Yes | Same backend. |
| Manual download | Yes | Yes | CSV + EDI/ABC. |
| Invoice list | Yes | Yes | |
| Filter store / supplier | Yes | No | Mobile is the current store only. |
| Filter status | Yes (this change) | Partial | Mobile search can match status text. |
| Search invoice # / vendor | Yes (this change) | Yes (this change) | |
| Invoice detail (lines, UPC, totals) | Yes | Yes | |
| Rematch / re-read | Yes | Partial | Mobile rematch added. Re-read photo is web-only. |
| Cost summary | Partial | Partial | Totals on the invoice. No org-wide cost report in the store UI. |
| Error log / retry failed | Partial | Partial | Failed status shown; re-read is web. |
| CSV / EDI download | Yes | Yes | No PDF invoice export on either. |
| POS: Modisoft / Square / Toast / CSV | Yes | No | Web Connected Systems. |
| POS: PDI | No | No | PDI is the ABC file format, not a live POS connector. |
| Sync to POS from invoice | Yes (this change) | No | `syncPos` was unused on the detail page. |
| User profile | Yes | Partial | Email/name displayed; password change is web. |
| Notification preferences | No | No | |
| API keys | Yes (create) | Partial (view) | |
| Connected integrations | Yes | No | |
| Offline upload queue | No | Yes | Flushes on reconnect. |
| Push notifications | No | No | |
| Deep links to invoice/store | Partial | No | Web URLs only. |
| Analytics / audit log | Partial | No | Routed on web, not in the primary sidebar. |

## 2. Defect report

### Critical (fixed in this change)

| ID | Defect | Platform | Fix |
|---|---|---|---|
| C1 | Swipe-delete called `deleteInvoice(token, orgId, storeId, invoiceId)` but the client takes `(orgId, storeId, invoiceId)`. Deletes hit the wrong IDs and failed. | Mobile | Pass `org.id`, `store.id`, `invoice.id`. |
| C2 | Scanner always uploaded to the first *active* store, ignoring any later selection. Multi-store distributors could file invoices in the wrong store. | Mobile | Scanner and history use the selected store. |
| C3 | Accountants could open `/app/upload` and `/app/stores/:id/upload`. Backend already rejects `invoices.write`; the UI still offered the flow. | Browser | `StoreUploadGate`, nav, history upload button, and the upload page itself. |

### High (fixed in this change)

| ID | Defect | Platform | Fix |
|---|---|---|---|
| H1 | Email EDI opened `mailto:` with X12 in the body. Web emails ABC via Resend immediately. | Mobile | Recipient field + `POST .../email-edi`. |
| H2 | `auth.loading` was unused, so a saved session flashed Login before restore. If loading were honored, a missing session would spin forever. | Mobile | Splash while restoring; `finishLoading` when none. Rehydrate via `/me`. |
| H3 | No store switcher. | Mobile | Settings store chips + `select-store`. |
| H4 | Sidebar store dropdown navigated but did not `select-store` or set `currentStoreId` for owner JWTs (`store_id` is null). Upload links could stay on the previous store. | Browser | `select-store` + `setCurrentStore`. |
| H5 | Refresh tokens stored, never used. Mid-session 401s forced a full sign-in. | Both | Refresh-and-retry interceptors. |
| H6 | Mobile logout did not revoke the refresh token. | Mobile | `POST /auth/logout`. |
| H7 | Invoice history defaulted to 25 per store and 100 org-wide, with no search. | Both | Limit up to 500; search + status filter on web; search on mobile. |
| H8 | `syncPos` client existed but invoice detail had no button. | Browser | Sync to POS on the invoice. |

### High / remaining (not in this change)

| ID | Defect | Why not here |
|---|---|---|
| H9 | No password reset on either platform. | New email + token flow; needs product copy and Resend templates. |
| H10 | Mobile cannot upload PDF; web can. | Requires `expo-document-picker` and a store build. |
| H11 | No Stripe checkout on mobile. | Billing stays on the website by design for now; surface a “open billing on web” link later. |
| H12 | POS connect / test / retry is web-only. | Large settings UI; managers still need the website for first-time POS setup. |
| H13 | Invite store managers is web-only. | Email accept already works in the browser. |
| H14 | Org invoice list still caps at 500; no pagination UI. | Enough for launch volume; add cursor pagination before 500+ stores. |

### Medium (remaining)

- Web Analytics and Audit routes exist but are not in the main sidebar.
- Mobile has no date-range filter.
- `shrinkBase64` cannot re-encode; camera quality is the only compression.
- No confirmation before leaving an in-progress web upload tab.
- No PDF invoice export.
- Android hardware back / rotation not specially handled (React Navigation defaults).
- Tokens live in `localStorage` (XSS surface), not HttpOnly cookies.
- Stripe product name remains `"Invoice OCR"` on purpose (isolation check).

## 3. Performance baseline (from code + production health)

| Metric | Baseline | Source |
|---|---|---|
| API health | `/api/v1/ready` on Railway | Production deploy |
| OCR page timeout | 90s (`CLAUDE_EXTRACT_TIMEOUT_MS`) | `claudeVision.js` |
| OCR concurrency | 4 pages (`INVOICE_EXTRACT_CONCURRENCY`) | `invoiceService.js` |
| Timeout retries | None (timeouts are not retried) | `extract.test.js` |
| Upload size | 25 MB / file, 20 files | invoice router multer |
| Invoice list | 100 default, 500 max | this change |
| History poll | ~2s while `processing` | web + mobile |
| Mobile capture quality | 0.45 JPEG, 500 KB target | `compress.js` / scanner |
| Rate limit | 600/min IP, GET/HEAD skipped | prior rate-limit fix |

Timed upload→EDI on a real distributor invoice still needs a production camera/PDF pass after deploy. Prior Core-Mark golden-invoice audits are the OCR accuracy baseline, not this UI pass.

## 4. Recommendations (distributor outreach)

**Ship this PR first.** It closes the launch-blocking mobile delete bug, wrong-store uploads, accountant upload UI, and Email EDI mismatch.

**Before first distributor sits down with the mobile app**

1. Confirm Email EDI from a phone: recipient other than the signed-in user, ABC attachment, From `relayedi.com`.
2. Confirm swipe-delete on Android and iOS.
3. Confirm a two-store owner scanning after switching stores files into the selected store, and that the same invoice appears on the website.
4. Walk an accountant invite: no upload tab, history + download still work.

**Next, if those distributors will not use the website at all**

5. Password reset.
6. PDF upload on mobile.
7. Deep link or in-app “Pay for this store” that opens web billing.
8. Pagination past 500 invoices.

**Do not block outreach on**

- Pixel-perfect button sizes between RN and Tailwind.
- Push notifications.
- PDI as a live POS (use ABC download / email).
- Renaming the Stripe product off `"Invoice OCR"`.
