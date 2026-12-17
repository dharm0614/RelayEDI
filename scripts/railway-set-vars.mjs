/**
 * Promote CLAUDE_API_KEY, ANTHROPIC_MODEL, DATABASE_URL, GO_UPC_API_KEY, and
 * REDIS_URL to Railway project Shared Variables and point every app service at
 * ${{shared.KEY}}. Plugin services (Postgres / Redis / UPC) are left alone.
 *
 * Usage: node scripts/railway-set-vars.mjs
 */
import { spawnSync } from "child_process";

const SHARED_KEYS = ["CLAUDE_API_KEY", "ANTHROPIC_MODEL", "DATABASE_URL", "GO_UPC_API_KEY", "REDIS_URL"];
const APP_SERVICES = ["invoice-ocr", "invoice-ocr-preview", "mexican-harvest"];
const PROJECT_ID = "f501d146-55fb-439b-bb3f-f1a2c23fdee1";
const ENVIRONMENT_ID = "176681d6-de19-4cc1-9c85-7f01c4bb1937";
const APP_SERVICE_IDS = {
  "invoice-ocr": "6ca6e22c-67a1-44cc-a287-446858ad3c10",
  "invoice-ocr-preview": "085ac433-680f-45b9-a3e9-b492f53ecb96",
  "mexican-harvest": "acbd6718-69cb-4e84-9f91-c45cd9438cfe",
};
const PLUGIN_SERVICE_IDS = [
  "62725689-2d2d-4333-8b43-2b21ad53bbe8", // Postgres
  "7a62b3a7-451a-4ded-9685-0b4eb456c102", // Postgres-67b9
  "8cc05aa0-1f80-4d7d-a32a-1ac5e82e2674", // Redis
  "e48d1512-b29f-406d-b38a-69ffee45a62c", // UPC
];

function railway(args, { input } = {}) {
  const result = spawnSync("railway", args, {
    encoding: "utf8",
    input,
    maxBuffer: 20 * 1024 * 1024,
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `railway ${args.join(" ")} failed`).slice(0, 500));
  }
  return result.stdout;
}

function railwayJson(args) {
  return JSON.parse(railway(args));
}

const status = spawnSync("railway", ["status", "--json"], { encoding: "utf8" });
if (status.status !== 0) {
  console.error("Railway CLI is not linked. Run: railway login && railway link");
  process.exit(2);
}

const webVars = railwayJson(["variable", "list", "--service", "invoice-ocr", "--json"]);
const redisVars = railwayJson(["variable", "list", "--service", "Redis", "--json"]);
const sharedValues = {
  CLAUDE_API_KEY: webVars.CLAUDE_API_KEY,
  ANTHROPIC_MODEL: webVars.ANTHROPIC_MODEL || "claude-sonnet-4-6",
  DATABASE_URL: webVars.DATABASE_URL,
  GO_UPC_API_KEY: webVars.GO_UPC_API_KEY,
  REDIS_URL: redisVars.REDIS_URL || webVars.REDIS_URL,
};

for (const key of SHARED_KEYS) {
  const value = String(sharedValues[key] || "");
  if (!value || value.includes("${{shared.")) {
    console.error(`Missing resolved source value for shared ${key}`);
    process.exit(1);
  }
}

const upsert = `
mutation($input: VariableUpsertInput!) {
  variableUpsert(input: $input)
}
`;
const configure = `
mutation($input: SharedVariableConfigureInput!) {
  sharedVariableConfigure(input: $input) { name }
}
`;

for (const name of SHARED_KEYS) {
  railway(["api", upsert, "--variables", JSON.stringify({
    input: {
      projectId: PROJECT_ID,
      environmentId: ENVIRONMENT_ID,
      name,
      value: sharedValues[name],
      skipDeploys: true,
    },
  })]);
  railway(["api", configure, "--variables", JSON.stringify({
    input: {
      projectId: PROJECT_ID,
      environmentId: ENVIRONMENT_ID,
      name,
      enabledServiceIds: Object.values(APP_SERVICE_IDS),
      disabledServiceIds: PLUGIN_SERVICE_IDS,
    },
  })]);
  console.log(`shared ${name}`);
}

const setRefs = `
mutation($input: VariableUpsertInput!) {
  variableUpsert(input: $input)
}
`;
for (const service of APP_SERVICES) {
  for (const name of SHARED_KEYS) {
    railway(["api", setRefs, "--variables", JSON.stringify({
      input: {
        projectId: PROJECT_ID,
        environmentId: ENVIRONMENT_ID,
        serviceId: APP_SERVICE_IDS[service],
        name,
        value: `\${{shared.${name}}}`,
        skipDeploys: true,
      },
    })]);
  }
  console.log(`referenced shared vars on ${service}`);
}

for (const service of APP_SERVICES) {
  const vars = railwayJson(["variable", "list", "--service", service, "--json"]);
  const missing = SHARED_KEYS.filter((key) => !vars[key]);
  if (missing.length) {
    console.error(`${service} is missing ${missing.join(", ")}`);
    process.exit(1);
  }
  console.log(`${service} has ${SHARED_KEYS.join(", ")}`);
}
