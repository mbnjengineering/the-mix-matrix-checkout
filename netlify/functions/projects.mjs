import { config, adminAuth, reply, failure } from "./lib/project-config.mjs";
import { ProjectError, validBookingKey, projectIdFor, validCents, makeProject, publicProject, adminProject, summary, validId } from "./lib/project-core.mjs";
import { quoteFor } from "./lib/catalog.mjs";
import { validatePurchase } from "./lib/validation.mjs";
import { create, load, reconcile, authenticate, link, startPayment, cancelPending, listProjects, recordExternal, voidExternal, setWorkflow } from "./lib/project-store.mjs";

export async function handleProjectRequest(req,configure=config) {
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  try {
    const cfg=configure(req), body=await req.json();
    if(!body||typeof body!=="object"||Array.isArray(body))throw new ProjectError("Invalid request.");
    const {action,id,token}=body;
    if(action==="create") {
      if(!validBookingKey(body.bookingKey))throw new ProjectError("Invalid booking reference.");
      const purchase=validatePurchase(body);
      let quote;
      try {quote=quoteFor({requestedItems:purchase.items});}catch(e){throw new ProjectError(e.message);}
      const project=await create(cfg.store,makeProject({id:projectIdFor(cfg.secret,body.bookingKey),purchase,quote}));
      // A reused booking key may only recover the original locked quote.
      if(project.customerEmail!==purchase.customerEmail || project.totalCents!==quote.totalCents ||
        JSON.stringify(project.lineItems)!==JSON.stringify(quote.lineItems.map(({name,quantity,amountCents,chargedAmountCents})=>({name,quantity,amountCents,chargedAmountCents}))))
        throw new ProjectError("This booking reference already belongs to a different quote. Start a new project.",409);
      return reply({project:publicProject(project),url:link(cfg,project.id)});
    }
    if(action==="get"||action==="pay"||action==="cancel") {
      authenticate(cfg,id,token);
      if(action==="pay")return reply(await startPayment(cfg,id,body.amountCents));
      const project=action==="cancel"?await cancelPending(cfg,id):await reconcile(cfg,id);
      return reply({project:publicProject(project)});
    }
    adminAuth(req,cfg);
    if(action==="admin-list") {
      const projects=await listProjects(cfg);
      return reply({projects:projects.map(p=>adminProject(p,link(cfg,p.id))),mode:cfg.mode});
    }
    if(action==="admin-workflow") {
      const p=await setWorkflow(cfg,id,body.workStatus,body.dueDate);
      return reply({project:adminProject(p,link(cfg,id))});
    }
    if(action==="admin-refresh") {
      const p=await reconcile(cfg,id);return reply({project:adminProject(p,link(cfg,id))});
    }
    if(action==="admin-record"||action==="admin-void"){
      if(body.confirmed!==true)throw new ProjectError("Confirm this is a record-only update; no money will be moved.");
      const p=action==="admin-record"?await recordExternal(cfg,id,body.amountCents,body.reference,body.paidDate):await voidExternal(cfg,id,body.paymentId);
      return reply({project:adminProject(p,link(cfg,id))});
    }
    if(action==="admin-custom") {
      if(!validBookingKey(body.bookingKey)||!validCents(body.amountCents)||body.amountCents<100||
        typeof body.title!=="string"||!body.title.trim()||body.title.length>120)throw new ProjectError("Enter a valid custom project title and total (minimum $1).");
      const purchase=validatePurchase({...body,items:[]});
      const total=body.amountCents,quote={subtotalCents:total,totalCents:total,discountCents:0,discountSummary:"",
        lineItems:[{name:body.title.trim(),quantity:1,amountCents:total,chargedAmountCents:total}]};
      const p=await create(cfg.store,makeProject({id:projectIdFor(cfg.secret,body.bookingKey),purchase,quote,custom:true}));
      return reply({project:adminProject(p,link(cfg,p.id))});
    }
    throw new ProjectError("Unknown project action.",404);
  }catch(e){return failure(e);}
}

export default req=>handleProjectRequest(req);
