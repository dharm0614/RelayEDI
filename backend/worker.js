import dotenv from "dotenv";
dotenv.config();

import { requireClaudeApiKey } from "../lib/claudeApiKey.js";
import { processNextJob } from "./services/jobQueue.js";

requireClaudeApiKey("Job worker");
console.log("Relay job worker started (Redis keys prefixed invoice_ocr:)");

async function loop() {
  while (true) {
    try {
      const job = await processNextJob();
      if (!job) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    } catch (err) {
      console.error(err);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

loop();
