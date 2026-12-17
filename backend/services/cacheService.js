import { Redis } from "@upstash/redis";
import { createClient } from "redis";
import {
  GAP_QUEUE_KEY,
  JOB_QUEUE_KEY,
  REDIS_PREFIX,
  SUB_CACHE_TTL_SECONDS,
  UPC_CACHE_KEY,
  UPC_CACHE_TTL_SECONDS,
  subscriptionCacheKey,
} from "../lib/config.js";

export { GAP_QUEUE_KEY, JOB_QUEUE_KEY };

export function jobQueueKey(job) {
  if (job?.type === "gap_fill" || job?.type === "gap_aggregate") return GAP_QUEUE_KEY;
  return JOB_QUEUE_KEY;
}

const memory = new Map();
let restClient = null;
let restDisabled = false;
let tcpClient = null;
let tcpReady = null;
let tcpDisabled = false;

function restConfigured() {
  return !restDisabled && Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function disableRest(err) {
  const message = String(err?.message || err || "");
  if (!restDisabled && message.includes("res.map is not a function")) {
    restDisabled = true;
    console.warn("Redis REST disabled (endpoint is not Upstash-compatible). Using memory/TCP fallback.");
  }
}

function tcpConfigured() {
  return Boolean(process.env.REDIS_URL);
}

function getRest() {
  if (!restConfigured()) return null;
  if (!restClient) {
    restClient = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN,
    });
  }
  return restClient;
}

async function getTcp() {
  if (!tcpConfigured() || tcpDisabled) return null;
  if (!tcpReady) {
    tcpClient = createClient({
      url: process.env.REDIS_URL,
      disableOfflineQueue: true,
      socket: {
        connectTimeout: 4000,
        reconnectStrategy(retries) {
          if (retries > 1) {
            tcpDisabled = true;
            return false;
          }
          return 200;
        },
      },
    });
    tcpClient.on("error", (err) => {
      if (String(err.message).includes("rate-limited")) {
        tcpDisabled = true;
      }
      console.warn("Redis TCP error:", err.message);
    });
    tcpReady = tcpClient.connect().catch((err) => {
      tcpDisabled = true;
      console.warn("Redis TCP connect failed:", err.message);
      return null;
    });
  }
  const client = await tcpReady;
  if (!client || tcpDisabled) return null;
  return tcpClient;
}

function memoryGet(key) {
  const entry = memory.get(key);
  if (!entry) return null;
  if (entry.expiresAt && entry.expiresAt < Date.now()) {
    memory.delete(key);
    return null;
  }
  return entry.value;
}

function memorySet(key, value, ttlSeconds) {
  memory.set(key, {
    value,
    expiresAt: ttlSeconds ? Date.now() + ttlSeconds * 1000 : null,
  });
}

function serialize(value) {
  return JSON.stringify(value);
}

function deserialize(raw) {
  if (raw == null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

export async function cacheGet(key) {
  try {
    const tcp = await getTcp();
    if (tcp) return deserialize(await tcp.get(key));
  } catch (err) {
    console.warn("Redis TCP get failed:", err.message);
  }
  const rest = getRest();
  if (rest) {
    try {
      return await rest.get(key);
    } catch (err) {
      disableRest(err);
      console.warn("Redis REST get failed:", err.message);
    }
  }
  return memoryGet(key);
}

export async function cacheSet(key, value, ttlSeconds) {
  memorySet(key, value, ttlSeconds);
  try {
    const tcp = await getTcp();
    if (tcp) {
      if (ttlSeconds) await tcp.set(key, serialize(value), { EX: ttlSeconds });
      else await tcp.set(key, serialize(value));
      return;
    }
  } catch (err) {
    console.warn("Redis TCP set failed:", err.message);
  }
  const rest = getRest();
  if (rest) {
    try {
      if (ttlSeconds) await rest.set(key, value, { ex: ttlSeconds });
      else await rest.set(key, value);
    } catch (err) {
      disableRest(err);
      console.warn("Redis REST set failed:", err.message);
    }
  }
}

export async function cacheDel(key) {
  memory.delete(key);
  try {
    const tcp = await getTcp();
    if (tcp) await tcp.del(key);
  } catch (err) {
    console.warn("Redis TCP del failed:", err.message);
  }
  const rest = getRest();
  if (rest) {
    try {
      await rest.del(key);
    } catch (err) {
      disableRest(err);
      console.warn("Redis REST del failed:", err.message);
    }
  }
}

export async function getCachedUpcCatalog() {
  return cacheGet(UPC_CACHE_KEY);
}

export async function setCachedUpcCatalog(products) {
  return cacheSet(UPC_CACHE_KEY, products, UPC_CACHE_TTL_SECONDS);
}

export async function getCachedSubscription(userId) {
  return cacheGet(subscriptionCacheKey(userId));
}

export async function setCachedSubscription(userId, status) {
  return cacheSet(subscriptionCacheKey(userId), status, SUB_CACHE_TTL_SECONDS);
}

async function enqueueTo(key, payload) {
  try {
    const tcp = await getTcp();
    if (tcp) {
      await tcp.lPush(key, serialize(payload));
      return { backend: "redis", key };
    }
  } catch (err) {
    console.warn("Redis TCP enqueue failed:", err.message);
  }
  const rest = getRest();
  if (rest) {
    try {
      await rest.lpush(key, JSON.stringify(payload));
      return { backend: "redis", key };
    } catch (err) {
      disableRest(err);
      console.warn("Redis REST enqueue failed:", err.message);
    }
  }
  const queue = memoryGet(key) || [];
  queue.push(payload);
  memorySet(key, queue);
  return { backend: "memory", key };
}

export async function enqueueJob(job) {
  const payload = { ...job, queued_at: new Date().toISOString() };
  return enqueueTo(jobQueueKey(job), payload);
}

let restDequeueDisabled = false;

async function dequeueFrom(key) {
  try {
    const tcp = await getTcp();
    if (tcp) {
      const raw = await tcp.rPop(key);
      return deserialize(raw);
    }
  } catch (err) {
    console.warn("Redis TCP dequeue failed:", err.message);
  }
  const rest = !restDequeueDisabled && getRest();
  if (rest) {
    try {
      const raw = await rest.rpop(key);
      if (!raw) return null;
      return typeof raw === "string" ? JSON.parse(raw) : raw;
    } catch (err) {
      restDequeueDisabled = true;
      disableRest(err);
      console.warn("Redis REST dequeue failed:", err.message);
    }
  }
  const queue = memoryGet(key) || [];
  const job = queue.shift() || null;
  memorySet(key, queue);
  return job;
}

export async function dequeueJob({ allowGap = true } = {}) {
  const invoice = await dequeueFrom(JOB_QUEUE_KEY);
  if (invoice) return invoice;
  if (!allowGap) return null;
  return dequeueFrom(GAP_QUEUE_KEY);
}

export function isolationPrefix() {
  return REDIS_PREFIX;
}

export function getRedis() {
  return getRest();
}
