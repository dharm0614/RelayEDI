import AsyncStorage from "@react-native-async-storage/async-storage";
import { api } from "../api/client.js";

const KEY = "invoice_ocr_offline_queue";

export async function enqueueUpload(job) {
  const list = JSON.parse((await AsyncStorage.getItem(KEY)) || "[]");
  list.push({ ...job, id: `${Date.now()}-${Math.random()}`, queuedAt: Date.now() });
  await AsyncStorage.setItem(KEY, JSON.stringify(list));
}

export async function pendingCount() {
  const list = JSON.parse((await AsyncStorage.getItem(KEY)) || "[]");
  return list.length;
}

export async function flushQueue() {
  const list = JSON.parse((await AsyncStorage.getItem(KEY)) || "[]");
  if (!list.length) return { sent: 0, remaining: 0 };
  const remaining = [];
  let sent = 0;
  for (const job of list) {
    try {
      if (Array.isArray(job.files) && job.files.length) {
        await api.uploadMulti(job.orgId, job.storeId, job.files, job.metadata || {});
      } else {
        await api.uploadBase64(job.orgId, job.storeId, job.image, job.mediaType || "image/jpeg");
      }
      sent += 1;
    } catch {
      remaining.push(job);
    }
  }
  await AsyncStorage.setItem(KEY, JSON.stringify(remaining));
  return { sent, remaining: remaining.length };
}
