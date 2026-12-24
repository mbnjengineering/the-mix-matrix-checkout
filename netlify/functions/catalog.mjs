import { publicCatalog } from "./lib/catalog.mjs";

export async function handler(event) {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, headers: { Allow: "GET" }, body: "Method Not Allowed" };
  }

  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify({...publicCatalog(), projectPaymentsEnabled: process.env.PROJECT_PAYMENTS_ENABLED === "true"})
  };
}

