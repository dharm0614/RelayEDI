import { BigQuery } from "@google-cloud/bigquery";
import { query } from "../lib/db.js";
import { BIGQUERY_DATASET } from "../lib/config.js";

const EVENTS_TABLE = "events";
let datasetReady = false;
let bigquery = null;

function projectId() {
  return process.env.BIGQUERY_PROJECT_ID || "";
}

function datasetId() {
  const id = process.env.BIGQUERY_DATASET_ID || BIGQUERY_DATASET;
  if (id !== BIGQUERY_DATASET) {
    throw new Error(`Isolation violation: refusing BigQuery dataset "${id}". Use ${BIGQUERY_DATASET}.`);
  }
  return id;
}

function credentials() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    return JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  }
  return undefined;
}

function getBigQuery() {
  if (!projectId() && !process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    return null;
  }
  if (!bigquery) {
    bigquery = new BigQuery({
      projectId: projectId() || undefined,
      credentials: credentials(),
      keyFilename: process.env.GOOGLE_APPLICATION_CREDENTIALS || undefined,
    });
  }
  return bigquery;
}

async function ensureDataset() {
  const client = getBigQuery();
  if (!client || datasetReady) return client;

  const dsId = datasetId();
  const dataset = client.dataset(dsId);
  const [exists] = await dataset.exists();
  if (!exists) {
    await client.createDataset(dsId, { location: "US" });
  }
  const table = dataset.table(EVENTS_TABLE);
  const [tableExists] = await table.exists();
  if (!tableExists) {
    await dataset.createTable(EVENTS_TABLE, {
      schema: [
        { name: "event_name", type: "STRING" },
        { name: "user_id", type: "INTEGER" },
        { name: "store_name", type: "STRING" },
        { name: "properties", type: "JSON" },
        { name: "created_at", type: "TIMESTAMP" },
      ],
    });
  }
  datasetReady = true;
  return client;
}

export async function trackEvent(eventName, { userId = null, storeName = null, properties = {} } = {}) {
  const row = {
    event_name: eventName,
    user_id: userId,
    store_name: storeName,
    properties,
    created_at: new Date().toISOString(),
  };

  await query(
    `INSERT INTO analytics_events (event_name, user_id, store_name, properties)
     VALUES ($1, $2, $3, $4::jsonb)`,
    [eventName, userId, storeName, JSON.stringify(properties)]
  );

  try {
    const client = await ensureDataset();
    if (client) {
      await client.dataset(datasetId()).table(EVENTS_TABLE).insert([
        {
          ...row,
          properties: JSON.stringify(properties),
        },
      ]);
    }
  } catch (err) {
    console.warn("BigQuery event write skipped:", err.message);
  }
}

export async function getAnalyticsSummary() {
  const { rows } = await query(`
    SELECT
      COUNT(*) FILTER (WHERE event_name = 'invoice_uploaded' AND created_at >= NOW() - INTERVAL '1 day')::int AS daily_active_uploads,
      COUNT(DISTINCT user_id) FILTER (WHERE event_name = 'invoice_uploaded' AND created_at >= NOW() - INTERVAL '1 day')::int AS daily_active_stores,
      COUNT(*) FILTER (WHERE event_name = 'upc_matched')::int AS upc_matched,
      COUNT(*) FILTER (WHERE event_name = 'csv_exported')::int AS csv_exported,
      COUNT(*) FILTER (WHERE event_name = 'subscription_created')::int AS subscription_created,
      COUNT(*) FILTER (WHERE event_name = 'subscription_canceled')::int AS subscription_canceled
    FROM analytics_events
  `);
  return rows[0];
}
