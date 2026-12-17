Public snapshot of the RelayEDI codebase. The production repository is private.

# RelayEDI

Converts paper and PDF supplier invoices into X12 4010 EDI for POS import, using the Claude Vision API. Node.js, PostgreSQL, Redis.

Relay is the convenience-store product in this repo (relayedi.com). A distributor organization owns stores. A store user uploads invoice photos or a PDF. The API extracts the lines, matches them to a GTIN catalog, and writes an EDI 810, an ABC price-book file, or a CSV the back office can import.

## Key features

- Photo and PDF extraction. `backend/services/claudeVision.js` sends page images to the Claude Vision API and, for a text PDF, reads selectable text first through `backend/services/pdfTextService.js`.
- Structured fields. The extract prompt asks for supplier, invoice number, date, PO, and each line's name, pack size, case quantity, case cost, and barcode. `backend/services/sizeExtractorService.js` parses pack counts such as `12X16.9oz`.
- GS1 check digits. `backend/lib/gtin.js` computes and checks UPC-A, EAN-8, EAN-13, and GTIN-14. Catalog import rejects a bad check digit in `backend/services/catalogValidationService.js`. A barcode printed on the line is still kept when the check digit fails (`extractPrintedBarcode`).
- UPC catalog matching. `backend/services/upcMatcher.js` tries a store correction, a printed barcode, then a local catalog (Fuse.js over `upc_database`), then a Go-UPC barcode lookup cached in Redis.
- Multi-tenant access. Organizations and stores live in PostgreSQL. `backend/services/accessControl.js` lets an org admin see that org's stores and limits other roles to rows in `store_members`. `backend/middleware/permissions.js` is the role matrix (`owner`, `admin`, `org_admin`, `store_manager`, `user`, `accountant`, `rep`).
- POS export. `backend/services/edi810.js` writes an X12 4010 810. `backend/services/abcExport.js` writes the fixed-width ABC file used by Modisoft and PDI price-book import. `backend/services/csvExport.js` writes the Modisoft CSV. `backend/services/posIntegrationService.js` can also push that CSV to a Modisoft URL or catalog items to Square. Routes are `export/edi`, `export/abc`, and `export/csv` in `backend/routes/invoices.js`.

## Architecture

```mermaid
flowchart LR
  upload[Photo or PDF] --> vision[claudeVision.js]
  vision --> items[invoice line rows]
  items --> match[upcMatcher.js]
  match --> catalog[(upc_database)]
  items --> edi[edi810.js]
  items --> abc[abcExport.js]
  items --> csv[csvExport.js]
  edi --> pos[POS import]
  abc --> pos
  csv --> pos
```

PostgreSQL holds organizations, stores, invoices, and the UPC catalog. Redis (`REDIS_URL`, or Upstash REST) caches barcode lookups and the job queue. The web client is `frontend/` (React, Vite). The phone client is `mobile/` (Expo). Both call the same API.

## Tech stack

Used by the running API and clients:

- Node.js 20, Express, `pg`, `redis` and `@upstash/redis`
- Claude Vision over HTTPS (`CLAUDE_API_KEY` in `backend/lib/claudeApiKey.js`). There is no Anthropic SDK dependency.
- `pdfjs-dist` for PDF pages, `multer` for uploads, `fuse.js` for catalog search, `zxing-wasm` for barcodes on a page
- Stripe and Resend
- React and Vite (`frontend/`), Expo (`mobile/`)

`@google-cloud/bigquery` is optional analytics. The API still starts when it is unset.

## Repo structure

```
backend/    Express API, extraction, matching, EDI and ABC export
frontend/   React dashboard
mobile/     Expo scanner
docs/       Catalog notes. Screenshots are not committed yet.
scripts/    Env and deploy helpers
.github/    Workflow that runs railway up on main
```

## Setup and run

From a fresh clone, with Docker or a local Postgres on port 5432:

```bash
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
cp mobile/.env.example mobile/.env
```

Set `JWT_SECRET` (16+ characters), `DATABASE_URL`, and `CLAUDE_API_KEY` in `backend/.env`. `backend/lib/config.js` refuses to boot without the first and the Claude key. Placeholder values are in `backend/.env.example`.

```bash
npm run setup
npm run dev --prefix backend
npm run dev --prefix frontend
```

API health: `GET http://127.0.0.1:3001/api/v1/health`. Dashboard: `http://127.0.0.1:43123`.

`docker-compose.yml` starts Postgres 16, Redis 7, the API, and the web app. Tests:

```bash
npm test --prefix backend
```

These steps are the scripts in the root and `backend/package.json`. This pass did not boot Postgres or call Claude.

## Results

`npm run eval:invoices --prefix backend` is `backend/scripts/evaluateRealInvoices.js`. It reads JPEGs in `backend/test/fixtures/invoices/`, runs Claude extraction, then scores whether the catalog brand fits the item name. The saved run is `test-results/real-invoice-accuracy.json` (2026-08-22):

| Slice | Lines | Brand match |
| --- | --- | --- |
| National | 11 | 11 |
| Mexican | 19 | 16 |
| Overall | 30 | 27 |

The same file's `after_gap_fill` block marks all 30 correct. Its note says the Mexican images in that run were generated fixtures, and the original store photos were not in the workspace.

Matcher regression is separate. `backend/scripts/matcherRegression.js` fails the suite if Mexico Central invoice 2000001 drops below 82.7% brand match. That gate is catalog matching on one stored invoice, not OCR field accuracy.

## Deploy

Production is `main`. Root `package.json` `start`, `railway.json`, `nixpacks.toml`, and `Procfile` all run `node backend/server.js`. The API reads Postgres from `DATABASE_URL` and Redis from `REDIS_URL`. The web build is `frontend/`, deployed with the root `vercel.json`. Do not change those start commands from this tree without a deploy plan.

## Limitations

- The saved eval in test-results/ covers 30 fixture lines. Production accuracy tracking is not included in this public snapshot.
- PDI support is the ABC fixed-width writer and reader (`abcExport.js`, `backend/parsers/abcReader.js`). There is no PDI API client. Square support is a catalog push in `posIntegrationService.js`.
- A printed barcode with a bad check digit is kept. Catalog rows with a bad check digit are rejected.
- Go-UPC is barcode lookup only. Name search is not a paid Go-UPC call.
- EDI 810 omits suggested retail so a distributor price does not overwrite the store price book.
