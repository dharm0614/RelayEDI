import test from "node:test";
import assert from "node:assert/strict";
import { publicFrontendOrigin } from "../config/index.js";

const keys = [
  "NODE_ENV",
  "APP_PUBLIC_URL",
  "FRONTEND_URL",
  "RAILWAY_PUBLIC_DOMAIN",
  "RAILWAY_STATIC_URL",
];

function withEnv(overrides, fn) {
  const previous = {};
  for (const key of keys) previous[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(overrides)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
    fn();
  } finally {
    for (const key of keys) {
      if (previous[key] == null) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
}

test("production email links use the Railway origin when no public FRONTEND_URL is set", () => {
  withEnv(
    {
      NODE_ENV: "production",
      APP_PUBLIC_URL: "",
      FRONTEND_URL: "http://127.0.0.1:43123",
      RAILWAY_PUBLIC_DOMAIN: "invoice-ocr-production-d13b.up.railway.app",
      RAILWAY_STATIC_URL: "invoice-ocr-production-d13b.up.railway.app",
    },
    () => {
      assert.equal(
        publicFrontendOrigin(),
        "https://invoice-ocr-production-d13b.up.railway.app"
      );
    }
  );
});

test("FRONTEND_URL www origin wins over the Railway domain", () => {
  withEnv(
    {
      NODE_ENV: "production",
      APP_PUBLIC_URL: "",
      FRONTEND_URL: "https://www.relayedi.com,https://relayedi.com",
      RAILWAY_PUBLIC_DOMAIN: "relayedi.com",
    },
    () => {
      assert.equal(publicFrontendOrigin(), "https://www.relayedi.com");
    }
  );
});

test("APP_PUBLIC_URL wins over FRONTEND_URL and Railway", () => {
  withEnv(
    {
      NODE_ENV: "production",
      APP_PUBLIC_URL: "https://www.relayedi.com",
      FRONTEND_URL: "https://relayedi.com",
      RAILWAY_PUBLIC_DOMAIN: "invoice-ocr-production-d13b.up.railway.app",
    },
    () => {
      assert.equal(publicFrontendOrigin(), "https://www.relayedi.com");
    }
  );
});
