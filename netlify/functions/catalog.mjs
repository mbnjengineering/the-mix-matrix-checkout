import { publicCatalog } from "./lib/catalog.mjs";
import {projectPaymentsReady} from "./lib/project-config.mjs";

export async function handler(event) {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, headers: { Allow: "GET" }, body: "Method Not Allowed" };
  }

  const enabled = projectPaymentsReady(event.rawUrl || "https://" + (event.headers?.host || ""));
  let hostname = "";
  try { hostname = new URL(event.rawUrl || "https://" + (event.headers?.host || "")).hostname; } catch {}
  const review = process.env.CONTEXT === "deploy-preview" || /^deploy-preview-\d+--themixmatrixcheckout\.netlify\.app$/.test(hostname);
  const previewOnly = review && !enabled;
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    },
    body: JSON.stringify({...publicCatalog(), projectPaymentsEnabled: enabled || previewOnly, previewOnly})
  };
}

