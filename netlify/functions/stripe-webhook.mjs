import { config, reply, failure } from "./lib/project-config.mjs";
import { reconcile } from "./lib/project-store.mjs";
import { validId, ProjectError } from "./lib/project-core.mjs";

export default async req=>{
  if(req.method!=="POST")return reply({error:"Method not allowed."},405);
  try {
    const cfg=config(req);
    let event;
    try {event=cfg.stripe.webhooks.constructEvent(await req.text(),req.headers.get("stripe-signature"),cfg.webhookSecret);}
    catch {return reply({error:"Invalid webhook signature."},400);}
    if (event.livemode !== (cfg.mode === "live")) return reply({error:"Webhook mode mismatch."},400);
    const o=event.data.object;
    let id=o.metadata?.project_id;
    if(event.type.startsWith("charge.dispute.") && typeof o.charge==="string"){
      const charge=await cfg.stripe.charges.retrieve(o.charge);id=charge.metadata?.project_id;
    }
    const relevant=event.type.startsWith("checkout.session.")||event.type.startsWith("payment_intent.")||event.type.startsWith("charge.");
    if(relevant&&validId(id)){
      try {await reconcile(cfg,id);}catch(e){if(!(e instanceof ProjectError&&e.status===404))throw e;}
    }
    return reply({received:true});
  }catch(e){return failure(e);}
};
