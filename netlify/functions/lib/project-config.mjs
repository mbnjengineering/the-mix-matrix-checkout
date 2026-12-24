import Stripe from "stripe";
import { getStore } from "@netlify/blobs";
import { ProjectError, secureEqual } from "./project-core.mjs";

export function enabled() { return process.env.PROJECT_PAYMENTS_ENABLED === "true"; }
const PRODUCTION_ORIGIN = "https://themixmatrixcheckout.netlify.app";
function parseOrigin(raw) {
  try { const url=new URL(raw); if(url.protocol==="https:"||url.hostname==="localhost") return url.origin; } catch {}
  throw new ProjectError("The project payment system is not configured.",503);
}
// Dedicated project-payment keys in each mode preserve the legacy checkout credentials for rollback.
export function stripeDeployment(requestUrl, env=process.env) {
  const requestOrigin=new URL(requestUrl).origin;
  const production=requestOrigin===PRODUCTION_ORIGIN && (!env.CONTEXT||env.CONTEXT==="production");
  const site=parseOrigin(production ? PRODUCTION_ORIGIN : env.MIX_MATRIX_PREVIEW_URL || env.DEPLOY_PRIME_URL);
  const key=production ? env.MIX_MATRIX_STRIPE_LIVE_KEY : env.MIX_MATRIX_STRIPE_TEST_KEY;
  const webhookSecret=production ? env.MIX_MATRIX_STRIPE_LIVE_WEBHOOK_SECRET : env.MIX_MATRIX_STRIPE_TEST_WEBHOOK_SECRET;
  if (requestOrigin!==site) throw new ProjectError("Project payment origin is not configured for this deploy.",503);
  if (!production && !/^(sk|rk)_test_/.test(key||""))
    throw new ProjectError("Preview deployments require a dedicated Stripe test key.",503);
  if (production && !/^rk_live_/.test(key||""))
    throw new ProjectError("Production requires a dedicated restricted Stripe live key.",503);
  const mode=/^(sk|rk)_test_/.test(key||"")?"test":"live";
  if (mode==="live" && !production)
    throw new ProjectError("Live payment keys are allowed only on the existing production checkout.",503);
  return {key,webhookSecret,site,mode};
}
// Expose the upgraded checkout only when its complete deployment settings are present.
export function projectPaymentsReady(requestUrl,env=process.env) {
  if(env.PROJECT_PAYMENTS_ENABLED!=="true")return false;
  try {
    const {key,webhookSecret}=stripeDeployment(requestUrl,env);
    return Boolean(key&&webhookSecret?.startsWith("whsec_")&&env.MIX_MATRIX_PROJECT_SECRET?.length>=32&&env.MIX_MATRIX_ADMIN_KEY?.length>=32&&env.MIX_MATRIX_PROJECT_SECRET!==env.MIX_MATRIX_ADMIN_KEY);
  }catch{return false;}
}
export function config(req) {
  const {key,webhookSecret,site,mode}=stripeDeployment(req.url);
  const secret=process.env.MIX_MATRIX_PROJECT_SECRET;
  const adminKey=process.env.MIX_MATRIX_ADMIN_KEY;
  const issues=[];
  if(!enabled())issues.push("PROJECT_PAYMENTS_ENABLED not true");
  if(!key)issues.push("Stripe key unavailable");
  if(!secret||secret.length<32)issues.push("MIX_MATRIX_PROJECT_SECRET missing or too short");
  if(!adminKey||adminKey.length<32)issues.push("MIX_MATRIX_ADMIN_KEY missing or too short");
  if(!webhookSecret||!webhookSecret.startsWith("whsec_"))issues.push(mode==="live"?"MIX_MATRIX_STRIPE_LIVE_WEBHOOK_SECRET missing or invalid format":"MIX_MATRIX_STRIPE_TEST_WEBHOOK_SECRET missing or invalid format");
  if(secret&&secret===adminKey)issues.push("Project and admin keys must differ");
  if(issues.length){
    // Only report names of failed configuration checks. Never log the values.
    console.warn("MIX_MATRIX_SETUP_CHECK: "+issues.join("; "));
    const isAdminDiagnostic=req.headers.get("authorization")?.startsWith("Bearer ");
    // Return only non-sensitive setting names and validation conditions on dashboard requests.
    throw new ProjectError(isAdminDiagnostic?"Setup incomplete: "+issues.join("; "):"Project payments are not available yet. Please contact The Mix Matrix.",503);
  }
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
