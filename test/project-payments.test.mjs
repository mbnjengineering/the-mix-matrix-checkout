import test from "node:test";
import assert from "node:assert/strict";
import {quoteFor} from "../netlify/functions/lib/catalog.mjs";
import {depositFor,projectIdFor,tokenFor,secureEqual,summary,makeProject,validateAmount,reconcileAttempt,publicProject,adminProject,validateWorkflow} from "../netlify/functions/lib/project-core.mjs";
import {create,load,reconcile,startPayment,cancelPending,authenticate,setWorkflow} from "../netlify/functions/lib/project-store.mjs";
import {stripeDeployment,projectPaymentsReady} from "../netlify/functions/lib/project-config.mjs";

const stem="multitrack-stem-mixing",two="2track-mixing",master="mastering",dolby="dolby-atmos";
const quote=(...items)=>quoteFor({requestedItems:items.map(([id,quantity])=>({id,quantity}))});
const purchase={customerName:"Test Artist",customerEmail:"test@example.invalid",projectDetails:"Test project"};
const secret="a".repeat(64),id=projectIdFor(secret,"b".repeat(64));
function setup(){
  const data=new Map(),sessions=new Map(),idempotency=new Map();
  let version=0,creations=0;
  const store={
    async getWithMetadata(k){const v=data.get(k);return v?{data:structuredClone(v.value),etag:v.etag}:null;},
    async setJSON(k,v,{onlyIfNew,onlyIfMatch}={}){
      const current=data.get(k);
      if((onlyIfNew&&current)||(onlyIfMatch&&current?.etag!==onlyIfMatch))return{modified:false};
      const etag=String(++version);data.set(k,{etag,value:structuredClone(v)});return{modified:true,etag};
    }
  };
  const stripe={checkout:{sessions:{
    async create(params,{idempotencyKey}){
      if(idempotency.has(idempotencyKey))return structuredClone(sessions.get(idempotency.get(idempotencyKey)));
      ++creations;const sessionId="cs_"+creations;
      const o={id:sessionId,url:"https://checkout.stripe.test/"+sessionId,status:"open",payment_status:"unpaid",currency:"usd",
        amount_total:params.line_items[0].price_data.unit_amount,metadata:params.metadata,payment_intent:null};
      idempotency.set(idempotencyKey,sessionId);sessions.set(sessionId,o);return structuredClone(o);
    },
    async retrieve(id){if(!sessions.has(id))throw Error("missing session");return structuredClone(sessions.get(id));},
    async expire(id){const s=sessions.get(id);if(s.status!=="open")throw Error("closed");s.status="expired";return structuredClone(s);}
  }}};
  const cfg={secret,store,stripe,site:"https://example.invalid"};
  const get=async()=> (await load(store,id)).project;
  const setPaid=(sid,refund=0,disputed=false)=>{
    const s=sessions.get(sid);s.status="complete";s.payment_status="paid";
    s.payment_intent={status:"succeeded",amount_received:s.amount_total,latest_charge:{paid:true,currency:"usd",amount_refunded:refund,disputed,created:1700000000}};
  };
  return{cfg,get,sessions,setPaid,creations:()=>creations};
}
const init=async cfg=>create(cfg.store,makeProject({id,purchase,quote:quote([stem,5])}));
test("existing pricing stays unchanged",()=>{
  assert.equal(quote([stem,1]).totalCents,30000);
  assert.equal(quote([two,1]).totalCents,17500);
  assert.equal(quote([master,1]).totalCents,5000);
  assert.equal(quote([dolby,1]).totalCents,30000);
});
test("3 and 5 mix-song tiers, including mixed types and standalone services, stay unchanged",()=>{
  assert.equal(quote([stem,3]).totalCents,85500);
  assert.equal(quote([stem,5]).totalCents,127500);
  assert.equal(quote([stem,2],[two,1],[master,1]).totalCents,78375);
  assert.equal(quote([stem,5],[dolby,1]).totalCents,153000);
});
test("Dolby add-on tier never double-discounts; standalone Dolby remains full price",()=>{
  assert.equal(quote([stem,1],[dolby,2]).totalCents,88500);
  assert.equal(quote([stem,3],[dolby,1]).totalCents,114000);
  assert.equal(quote([master,5],[dolby,2]).totalCents,85000);
});
test("50% rounded up in whole cents, invalid payment amounts and residual blocked",()=>{
  assert.equal(depositFor(127501),63751);
  assert.throws(()=>validateAmount(0,10000));assert.throws(()=>validateAmount(10001,10000));
  assert.throws(()=>validateAmount(9975,10000));assert.throws(()=>validateAmount(100.5,10000));
  assert.equal(validateAmount(5000,10000),5000);
});
test("project link is unguessable and scoped; wrong token denied",()=>{
  assert.notEqual(projectIdFor(secret,"a".repeat(64)),id);
  assert.ok(secureEqual(tokenFor(secret,id),tokenFor(secret,id)));
  assert.throws(()=>authenticate({secret},id,"incorrect"));
  assert.doesNotThrow(()=>authenticate({secret},id,tokenFor(secret,id)));
});
test("project quote locked on a repeated creation",async()=>{
  const {cfg}=setup();await init(cfg);
  const recovered=await create(cfg.store,makeProject({id,purchase,quote:quote([stem,1])}));
  assert.equal(recovered.totalCents,127500);
});
test("partial payments do not unlock work until cumulative 50%; full unlocks delivery",async()=>{
  const {cfg,get,setPaid}=setup();await init(cfg);
  await startPayment(cfg,id,20000);assert.equal(summary(await get()).paidCents,0);
  setPaid("cs_1");let p=await reconcile(cfg,id);assert.equal(summary(p).paidCents,20000);assert.equal(summary(p).depositRemainingCents,43750);assert.equal(summary(p).canStart,false);
  await startPayment(cfg,id,43750);setPaid("cs_2");p=await reconcile(cfg,id);
  assert.equal(summary(p).canStart,true);assert.equal(summary(p).canDeliver,false);
  await startPayment(cfg,id,63750);setPaid("cs_3");p=await reconcile(cfg,id);
  assert.equal(summary(p).canDeliver,true);assert.equal(summary(p).balanceCents,0);
  await assert.rejects(()=>startPayment(cfg,id,50));
  p=await reconcile(cfg,id);assert.equal(summary(p).paidCents,127500);
});
test("concurrent different amounts create one Stripe session and reserve only one amount",async()=>{
  const {cfg,get,creations}=setup();await init(cfg);
  const [a,b]=await Promise.all([startPayment(cfg,id,10000),startPayment(cfg,id,30000)]);
  assert.equal(a.url,b.url);assert.equal(creations(),1);
  assert.equal((await get()).attempts.length,1);
});
test("cancelled checkout never credits money, can make a different payment",async()=>{
  const {cfg,get,creations}=setup();await init(cfg);
  await startPayment(cfg,id,20000);await cancelPending(cfg,id);
  assert.equal(summary(await get()).paidCents,0);
  assert.equal(summary(await get()).hasPending,false);
  await startPayment(cfg,id,25000);assert.equal(creations(),2);
});
test("async unpaid session blocks another separate checkout and credit",async()=>{
  const {cfg,sessions,get,creations}=setup();await init(cfg);
  await startPayment(cfg,id,20000);const s=sessions.get("cs_1");s.status="complete";s.payment_intent={status:"processing"};
  await reconcile(cfg,id);assert.equal(summary(await get()).paidCents,0);
  await assert.rejects(()=>startPayment(cfg,id,30000));await assert.rejects(()=>cancelPending(cfg,id));
  assert.equal(creations(),1);
});
test("refunds re-open balance and disputes freeze eligibility",async()=>{
  const {cfg,setPaid}=setup();await init(cfg);
  await startPayment(cfg,id,127500);setPaid("cs_1");
  assert.equal(summary(await reconcile(cfg,id)).canDeliver,true);
  setPaid("cs_1",100000);let p=await reconcile(cfg,id);assert.equal(summary(p).balanceCents,100000);assert.equal(summary(p).canStart,false);
  setPaid("cs_1",0,true);p=await reconcile(cfg,id);assert.equal(summary(p).status,"Needs review");await assert.rejects(()=>startPayment(cfg,id,10000));
});
test("mismatched Stripe metadata or amount is flagged, never credited",()=>{
  const p=makeProject({id,purchase,quote:quote([stem,1])});
  const a={id:"a",amountCents:5000,creditedCents:0};
  const x=reconcileAttempt(p,a,{metadata:{project_id:"wrong",attempt_id:"a"},currency:"usd",amount_total:5000});
  assert.equal(x.state,"review");assert.equal(x.creditedCents,0);
});
test("public response never includes Stripe session URL or session id",async()=>{
  const {cfg,get}=setup();await init(cfg);await startPayment(cfg,id,20000);
  const output=JSON.stringify(publicProject(await get()));
  assert.ok(!output.includes("cs_1"));assert.ok(!output.includes("checkout.stripe.test"));
});

test("already received external payments can be recorded once; voiding is ledger-only",async()=>{
  const {cfg,get}=setup();await init(cfg);
  const {recordExternal,voidExternal}=await import("../netlify/functions/lib/project-store.mjs");
  let p=await recordExternal(cfg,id,20000,"OLD-STRIPE-123","2026-01-01");
  assert.equal(summary(p).paidCents,20000);
  p=await recordExternal(cfg,id,20000,"OLD-STRIPE-123","2026-01-01");
  assert.equal(summary(p).paidCents,20000);
  await assert.rejects(()=>recordExternal(cfg,id,10000,"OLD-STRIPE-123","2026-01-01"));
  p=await voidExternal(cfg,id,p.attempts[0].id);
  assert.equal(summary(p).paidCents,0);
  assert.equal((await get()).attempts[0].state,"voided");
});
test("external payment refuses pending Stripe checkout",async()=>{
  const {cfg}=setup();await init(cfg);await startPayment(cfg,id,20000);
  const {recordExternal}=await import("../netlify/functions/lib/project-store.mjs");
  await assert.rejects(()=>recordExternal(cfg,id,20000,"ZELLE-123","2026-01-01"));
});

const testPreview="https://deploy-preview-1--themixmatrixcheckout.netlify.app";
const testProduction="https://themixmatrixcheckout.netlify.app";
const configEnv={SITE_URL:testProduction,MIX_MATRIX_PREVIEW_URL:testPreview,STRIPE_SECRET_KEY:"sk_live_fake",STRIPE_WEBHOOK_SECRET:"whsec_fake_legacy",MIX_MATRIX_STRIPE_LIVE_KEY:"rk_live_fake_project",MIX_MATRIX_STRIPE_LIVE_WEBHOOK_SECRET:"whsec_fake_live_project",MIX_MATRIX_STRIPE_TEST_KEY:"rk_test_fake",MIX_MATRIX_STRIPE_TEST_WEBHOOK_SECRET:"whsec_fake_test"};
test("preview selects dedicated test key and test webhook without relying on runtime context",()=>{
  assert.deepEqual(stripeDeployment(testPreview+"/api/projects",configEnv),{key:"rk_test_fake",webhookSecret:"whsec_fake_test",site:testPreview,mode:"test"});
  assert.throws(()=>stripeDeployment(testPreview,{...configEnv,MIX_MATRIX_STRIPE_TEST_KEY:undefined}),/dedicated Stripe test key/);
  assert.throws(()=>stripeDeployment(testPreview,{...configEnv,MIX_MATRIX_STRIPE_TEST_KEY:"rk_live_fake"}),/dedicated Stripe test key/);
});
test("production uses a separate restricted live key and webhook; legacy credentials are untouched",()=>{
  assert.deepEqual(stripeDeployment(testProduction+"/api/projects",{...configEnv,CONTEXT:"production"}),{key:"rk_live_fake_project",webhookSecret:"whsec_fake_live_project",site:testProduction,mode:"live"});
  assert.throws(()=>stripeDeployment(testProduction,{...configEnv,MIX_MATRIX_STRIPE_LIVE_KEY:undefined}),/restricted Stripe live key/);
  assert.throws(()=>stripeDeployment(testProduction,{...configEnv,MIX_MATRIX_STRIPE_LIVE_KEY:"rk_test_fake"}),/restricted Stripe live key/);
});
test("mismatched preview origin and production route in deploy-preview context fail closed",()=>{
  assert.throws(()=>stripeDeployment("https://other.example",configEnv),/origin/);
  assert.throws(()=>stripeDeployment(testProduction,{...configEnv,CONTEXT:"deploy-preview"}),/origin/);
});

test("unconfigured production falls back to original checkout; complete config enables it",()=>{
 const env={...configEnv,PROJECT_PAYMENTS_ENABLED:"true",MIX_MATRIX_PROJECT_SECRET:"a".repeat(64),MIX_MATRIX_ADMIN_KEY:"b".repeat(64)};
 assert.equal(projectPaymentsReady(testProduction,env),true);
 assert.equal(projectPaymentsReady(testProduction,{...env,MIX_MATRIX_STRIPE_LIVE_KEY:undefined}),false);
 assert.equal(projectPaymentsReady(testProduction,{...env,MIX_MATRIX_STRIPE_LIVE_WEBHOOK_SECRET:undefined}),false);
 assert.equal(projectPaymentsReady(testProduction,{...env,MIX_MATRIX_ADMIN_KEY:undefined}),false);
 assert.equal(projectPaymentsReady(testPreview,env),true);
});

test("studio workflow is private and old projects default to not scheduled",async()=>{
  const {cfg,get,creations}=setup();const original=await init(cfg);
  assert.equal(adminProject(original,"private").workStatus,"Not scheduled");
  assert.equal(adminProject(original,"private").dueDate,null);
  let p=await setWorkflow(cfg,id,"In progress","2027-01-15");
  assert.equal(adminProject(p,"private").workStatus,"In progress");
  assert.equal(adminProject(p,"private").dueDate,"2027-01-15");
  assert.equal(publicProject(p).workStatus,undefined);assert.equal(publicProject(p).dueDate,undefined);
  assert.equal(publicProject(p).workflow,undefined);
  assert.deepEqual(p.attempts,original.attempts);assert.equal(p.totalCents,original.totalCents);assert.equal(creations(),0);
  p=await setWorkflow(cfg,id,"Complete",null);
  assert.equal(adminProject(await get(),"private").dueDate,null);
  assert.equal(summary(p).canDeliver,false); // completing work never unlocks payment delivery
});
test("only real dates and allowed work statuses can be saved",()=>{
  assert.deepEqual(validateWorkflow("Ready to mix","2028-02-29"),{workStatus:"Ready to mix",dueDate:"2028-02-29"});
  for(const date of ["2027-02-29","2027-02-30","2027-13-01","2027-1-01","2027-01-01T00:00Z","",undefined,123])
    assert.throws(()=>validateWorkflow("Ready to mix",date));
  assert.throws(()=>validateWorkflow("Paid in full","2027-01-01"));
});
test("parallel studio and payment updates preserve both without duplicating charges",async()=>{
  const {cfg,get,setPaid,creations}=setup();await init(cfg);
  await Promise.all([startPayment(cfg,id,20000),setWorkflow(cfg,id,"In progress","2027-01-15")]);
  setPaid("cs_1");
  const [p]=await Promise.all([reconcile(cfg,id),setWorkflow(cfg,id,"Revisions","2027-01-15")]);
  const final=await get();
  assert.equal(summary(final).paidCents,20000);assert.equal(creations(),1);
  assert.equal(adminProject(final,"private").workStatus,"Revisions");
  assert.equal(adminProject(final,"private").dueDate,"2027-01-15");
});

test("admin workflow endpoint requires admin authentication and never exposes fields in customer response",async()=>{
  const {cfg,get}=setup();await init(cfg);cfg.adminKey="admin-".repeat(10);
  const {handleProjectRequest}=await import("../netlify/functions/projects.mjs");
  const request=(action,body={},authorized=false)=>handleProjectRequest(new Request("https://example.invalid/api/projects",{
    method:"POST",headers:{"Content-Type":"application/json",...(authorized?{Authorization:"Bearer "+cfg.adminKey}:{})},
    body:JSON.stringify({action,id,...body})
  }),()=>cfg);
  const payload={workStatus:"In progress",dueDate:"2027-01-02",token:tokenFor(cfg.secret,id)};
  let r=await request("admin-workflow",payload);assert.equal(r.status,401);
  assert.equal((await get()).workflow,undefined);
  r=await request("admin-workflow",payload,true);assert.equal(r.status,200);
  assert.equal((await r.json()).project.dueDate,"2027-01-02");
  r=await request("get",{token:payload.token});assert.equal(r.status,200);
  const client=(await r.json()).project;assert.equal(client.dueDate,undefined);assert.equal(client.workStatus,undefined);
  r=await request("admin-refresh",{},true);assert.equal((await r.json()).project.dueDate,"2027-01-02");
});
