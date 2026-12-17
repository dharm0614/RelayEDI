/**
 * Drop the Redis/Upstash upc_catalog cache so the next match reloads Postgres.
 * Run this AFTER harvestVapeGtins.js (that script unsets Redis env on purpose).
 */
import dotenv from "dotenv";
dotenv.config();

import { cacheDel } from "../services/cacheService.js";
import { UPC_CACHE_KEY } from "../lib/config.js";

const key = UPC_CACHE_KEY;
await cacheDel(key);
console.log(JSON.stringify({ flushed: key, redis: Boolean(process.env.UPSTASH_REDIS_REST_URL || process.env.REDIS_URL) }));
process.exit(0);
