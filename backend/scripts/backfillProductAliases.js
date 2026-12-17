import dotenv from "dotenv";
dotenv.config();
import { pool } from "../lib/db.js";
import { backfillProductAliases } from "../services/productAliasService.js";

const result = await backfillProductAliases({ limit: Number(process.env.ALIAS_BACKFILL_LIMIT || 8000) });
console.log(JSON.stringify(result, null, 2));
await pool.end();
