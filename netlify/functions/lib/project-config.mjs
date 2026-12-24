import Stripe from "stripe";
import { getStore } from "@netlify/blobs";
import { ProjectError, secureEqual } from "./project-core.mjs";

export function enabled() { return process.env.PROJECT_PAYMENTS_ENABLED === "true"; }
export function siteOrigin() {
  const raw=process.env.CONTEXT && process.env.CONTEXT!=="production"
    ? process.env.DEPLOY_PRIME_URL || process.env.SITE_URL : process.env.SITE_URL;
  try { const url=new URL(raw); if(url.protocol==="https:"||url.hostname==="localhost") return url.origin; } catch {}
  throw new ProjectError("The project payment system is not configured.",503);
}
export function config(req) {
  const key=process.env.STRIPE_SECRET_KEY;
  const secret=process.env.MIX_MATRIX_PROJECT_SECRET;
  const adminKey=process.env.MIX_MATRIX_ADMIN_KEY;
  const webhookSecret=process.env.STRIPE_WEBHOOK_SECRET;
  if (!enabled()||!key||!secret||secret.length<32||!adminKey||adminKey.length<32||!webhookSecret||!webhookSecret.startsWith("whsec_")||secret===adminKey)
    throw new ProjectError("Project payments are not available yet. Please contact The Mix Matrix.",503);
  if (process.env.CONTEXT && process.env.CONTEXT!=="production" && !/^(sk|rk)_test_/.test(key))
    throw new ProjectError("Preview deployments require a Stripe test key.",503);
  const mode=/^(sk|rk)_test_/.test(key)?"test":"live";
  const site=siteOrigin();
  const requestOrigin=new URL(req.url).origin;
  // Refuse mismatched deployments rather than redirecting a test checkout to production.
  if (requestOrigin !== site) throw new ProjectError("Project payment origin is not configured for this deploy.",503);
  if (mode==="live" && site !== "https://themixmatrixcheckout.netlify.app")
    throw new ProjectError("Live payment keys are allowed only on the existing production checkout.",503);
  return {secret,adminKey,webhookSecret,site,mode,stripe:new Stripe(key,{maxNetworkRetries:1}),
    store:getStore({name:"mix-matrix-projects-"+mode,consistency:"strong"})};
}
export function adminAuth(req,cfg) {
  if(!secureEqual(req.headers.get("authorization")||"","Bearer "+cfg.adminKey))
    throw new ProjectError("Invalid admin access key.",401);
}
export function reply(data,status=200) {
  return Response.json(data,{status,headers:{"Cache-Control":"no-store","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"}});
}
export function failure(error) {
  if (error instanceof ProjectError) return reply({error:error.message},error.status);
  if (error.name==="RequestValidationError") return reply({error:error.message},400);
  if (error instanceof SyntaxError) return reply({error:"Invalid request."},400);
  // Never log request bodies, links, PII or payment processor secrets.
  console.error("Project API failure",error?.type||error?.name||"Error",error?.code||"");
  return reply({error:"Could not verify the project right now. Try again; no additional payment was confirmed."},503);
}
