import { projectDetailMetadata } from "./validation.mjs";
import { ProjectError, activeAttempt, summary, makeAttempt, validateAmount,
  reconcileAttempt, tokenFor, secureEqual,validId,validateWorkflow } from "./project-core.mjs";

const key=id=>"project/"+id;
export async function load(store,id) {
  if(!validId(id)) throw new ProjectError("Project not found.",404);
  const entry=await store.getWithMetadata(key(id),{type:"json",consistency:"strong"});
  if (!entry?.data||!entry.etag) throw new ProjectError("Project not found.",404);
  return {project:entry.data,etag:entry.etag};
}
export async function create(store,project) {
  await store.setJSON(key(project.id),project,{onlyIfNew:true});
  return (await load(store,project.id)).project;
}
export async function update(store,id,change) {
  for(let retry=0;retry<6;retry++){
    const {project,etag}=await load(store,id);
    const next=await change(project);
    if(!next || JSON.stringify(next)===JSON.stringify(project))return project;
    next.updatedAt=new Date().toISOString();
    const result=await store.setJSON(key(id),next,{onlyIfMatch:etag});
    if(result.modified)return next;
  }
  throw new ProjectError("Another update is in progress. Please refresh and try again.",409);
}
export function authenticate(cfg,id,token) {
  if(!validId(id)||!secureEqual(token,tokenFor(cfg.secret,id)))throw new ProjectError("Invalid or incomplete project link.",401);
}
export function link(cfg,id) { return cfg.site+"/project.html#"+id+"."+tokenFor(cfg.secret,id); }
export async function reconcile(cfg,id) {
  return update(cfg.store,id,async project=>{
    const attempts=await Promise.all(project.attempts.map(async a=>{
      if(!a.sessionId||["expired","failed"].includes(a.state))return a;
      const session=await cfg.stripe.checkout.sessions.retrieve(a.sessionId,{expand:["payment_intent.latest_charge"]});
      return reconcileAttempt(project,a,session);
    }));
    return {...project,attempts};
  });
}
export async function startPayment(cfg,id,requested) {
  await reconcile(cfg,id);
  const project=await update(cfg.store,id,p=>{
    const pending=activeAttempt(p), s=summary(p);
    if(s.review)throw new ProjectError("This account needs review before another payment. Please contact The Mix Matrix.",409);
    if(pending)return p;
    if(!s.balanceCents)throw new ProjectError("This project is already paid in full.",409);
    if(p.attempts.length>=100)throw new ProjectError("Contact The Mix Matrix for assistance with this project.",409);
    validateAmount(requested,s.balanceCents);
    return {...p,attempts:[...p.attempts,makeAttempt(requested)]};
  });
  let attempt=activeAttempt(project);
  if(!attempt)throw new ProjectError("No pending payment.",409);
  if(attempt.sessionId){
    const session=await cfg.stripe.checkout.sessions.retrieve(attempt.sessionId);
    if(session.status==="open"&&session.url)return {url:session.url,resumed:true,amountCents:attempt.amountCents};
    throw new ProjectError("Payment is already processing or completed. Refresh your balance.",409);
  }
  // The reservation is written before calling Stripe. Identical retries always
  // use the same attempt ID, amount and expiry (never a second payment).
  if(Date.now()-Date.parse(attempt.createdAt)>=20*60*60*1000)
    throw new ProjectError("An interrupted checkout needs review. Please contact The Mix Matrix.",409);
  const metadata={project_id:project.id,attempt_id:attempt.id,project_total_usd:(project.totalCents/100).toFixed(2),
    deposit_usd:(Math.ceil(project.totalCents/2)/100).toFixed(2),customer_name:project.customerName,customer_email:project.customerEmail,discount_summary:project.discountSummary||"none",...projectDetailMetadata(project.projectDetails),services:project.lineItems.map(l=>l.name+" x"+l.quantity).join(" | ").slice(0,500)};
  const url=link(cfg,id), path=cfg.site+"/project.html";
  const fragment=url.slice(url.indexOf("#"));
  const session=await cfg.stripe.checkout.sessions.create({
    mode:"payment",submit_type:"pay",customer_email:project.customerEmail,billing_address_collection:"auto",
    allow_promotion_codes:false,expires_at:attempt.expiresAt,
    line_items:[{quantity:1,price_data:{currency:"usd",unit_amount:attempt.amountCents,product_data:{
      name:"The Mix Matrix — project payment", description:"Payment toward "+project.lineItems.map(l=>l.name+" x"+l.quantity).join(", ").slice(0,350)
    }}}],
    metadata,payment_intent_data:{metadata,receipt_email:project.customerEmail},
    success_url:path+"?checkout=returned"+fragment,cancel_url:path+"?checkout=cancelled"+fragment
  },{idempotencyKey:"mm-"+id+"-"+attempt.id});
  // Persist the returned session even if a timed-out retry discovers it closed.
  await update(cfg.store,id,p=>({...p,attempts:p.attempts.map(a=>a.id===attempt.id && !a.sessionId ? {...a,sessionId:session.id,state:"open"}:a)}));
  if(session.status!=="open"||!session.url){await reconcile(cfg,id);throw new ProjectError("This checkout is no longer open. Refresh your balance before continuing.",409);}
  return {url:session.url,resumed:attempt.amountCents!==requested,amountCents:attempt.amountCents};
}
export async function cancelPending(cfg,id) {
  const project=await reconcile(cfg,id), attempt=activeAttempt(project);
  if(!attempt)return project;
  if(!attempt.sessionId)throw new ProjectError("Checkout is being prepared or requires review. Please retry or contact The Mix Matrix.",409);
  if(attempt.state!=="open")throw new ProjectError("Stripe is processing this payment. Wait for it to finish before starting another.",409);
  try {await cfg.stripe.checkout.sessions.expire(attempt.sessionId);}catch { /* Reconcile authoritative Stripe state below. */ }
  return reconcile(cfg,id);
}
export async function listProjects(cfg) {
  const {blobs}=await cfg.store.list({prefix:"project/"});
  const all=await Promise.all(blobs.map(b=>cfg.store.get(b.key,{type:"json",consistency:"strong"})));
  return all.filter(Boolean).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}

// Admin-only. The existing conditional write preserves concurrent payment updates.
export async function setWorkflow(cfg,id,workStatus,dueDate) {
  const workflow=validateWorkflow(workStatus,dueDate);
  return update(cfg.store,id,p=>({...p,workflow}));
}

// An admin records money received outside this checkout (including old invoices).
// This never performs a financial transaction. The unique reference is a retry guard.
export async function recordExternal(cfg,id,amount,reference,paidAt) {
  if(typeof reference!=="string"||reference.trim().length<3||reference.length>150)throw new ProjectError("Enter a unique payment reference.");
  if(typeof paidAt!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(paidAt))throw new ProjectError("Enter the received date.");
  const date=new Date(paidAt+"T12:00:00Z");
  if(!Number.isFinite(+date)||date.toISOString().slice(0,10)!==paidAt||date>Date.now()+24*60*60*1000)
    throw new ProjectError("Enter a valid past or current received date.");
  await reconcile(cfg,id);
  return update(cfg.store,id,p=>{
    const duplicate=p.attempts.find(a=>a.method==="Owner recorded"&&a.reference===reference.trim());
    if(duplicate){
      if(duplicate.amountCents!==amount||duplicate.paidAt!==date.toISOString())throw new ProjectError("That reference has already been used for a different payment.",409);
      return p;
    }
    if(activeAttempt(p)||summary(p).review)throw new ProjectError("Resolve the pending or disputed checkout before recording an external payment.",409);
    validateAmount(amount,summary(p).balanceCents);
    return {...p,attempts:[...p.attempts,{...makeAttempt(amount),state:"paid",creditedCents:amount,method:"Owner recorded",reference:reference.trim(),paidAt:date.toISOString()}]};
  });
}
export async function voidExternal(cfg,id,paymentId) {
  await reconcile(cfg,id);
  return update(cfg.store,id,p=>{
    if(activeAttempt(p))throw new ProjectError("Resolve the pending checkout before voiding an external payment.",409);
    const a=p.attempts.find(a=>a.id===paymentId&&a.method==="Owner recorded");
    if(!a)throw new ProjectError("External payment record not found.",404);
    return {...p,attempts:p.attempts.map(a=>a.id===paymentId?{...a,state:"voided",creditedCents:0,voidedAt:new Date().toISOString()}:a)};
  });
}
