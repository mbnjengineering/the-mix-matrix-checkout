import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";

export class ProjectError extends Error {
  constructor(message, status=400) { super(message); this.status=status; }
}
export const MIN_PAYMENT = 50; // Stripe USD minimum
export const depositFor = total => Math.ceil(total / 2);
export const validCents = value => Number.isSafeInteger(value) && value >= 0 && value <= 99999999;
export const projectIdFor = (secret, bookingKey) => createHmac("sha256",secret).update("booking:"+bookingKey).digest("hex").slice(0,32);
export const tokenFor = (secret, id) => createHmac("sha256",secret).update("portal:"+id).digest("hex");
export const validId = id => typeof id === "string" && /^[a-f0-9]{32}$/.test(id);
export const validBookingKey = key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
export function secureEqual(a,b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const x=Buffer.from(a), y=Buffer.from(b);
  return x.length===y.length && timingSafeEqual(x,y);
}
export const makeAttempt = (amount, now=Date.now()) => ({
  id: randomUUID(), amountCents:amount, createdAt:new Date(now).toISOString(),
  expiresAt:Math.floor(now/1000)+45*60, state:"reserved", sessionId:null, creditedCents:0,
});
export const activeAttempt = project => project.attempts.find(a => ["reserved","open","processing"].includes(a.state));
export const needsReview = project => project.attempts.some(a => a.state==="review");
export function summary(project) {
  const paidCents=project.attempts.reduce((sum,a)=>sum+(a.creditedCents||0),0);
  const depositCents=depositFor(project.totalCents);
  const balanceCents=Math.max(0,project.totalCents-paidCents);
  const review=needsReview(project)||paidCents>project.totalCents;
  const status=review?"Needs review":balanceCents===0?"Paid in full":paidCents>=depositCents?"Deposit met":"Awaiting deposit";
  return {paidCents,depositCents,balanceCents,depositRemainingCents:Math.max(0,depositCents-paidCents),status,
    canStart:!review&&paidCents>=depositCents,canDeliver:!review&&balanceCents===0,hasPending:!!activeAttempt(project),review};
}
export function validateAmount(amount,balance) {
  if (!validCents(amount) || amount < MIN_PAYMENT || amount > balance)
    throw new ProjectError("Enter a payment between $0.50 and the remaining balance.");
  if (balance-amount>0 && balance-amount<MIN_PAYMENT)
    throw new ProjectError("Please pay the full balance instead of leaving less than $0.50.");
  return amount;
}
export function makeProject({id,purchase,quote,custom=false,now=new Date().toISOString()}) {
  return {version:1,id,createdAt:now,updatedAt:now,customerName:purchase.customerName,
    customerEmail:purchase.customerEmail,projectDetails:purchase.projectDetails,custom,
    subtotalCents:quote.subtotalCents,discountCents:quote.discountCents,
    discountSummary:quote.discountSummary||"",totalCents:quote.totalCents,
    currency:"usd",lineItems:quote.lineItems.map(({name,quantity,amountCents,chargedAmountCents})=>({name,quantity,amountCents,chargedAmountCents})),attempts:[]};
}
export function publicProject(p) {
  const {customerName,customerEmail,projectDetails,id,createdAt,updatedAt,totalCents,subtotalCents,discountCents,discountSummary,lineItems,custom}=p;
  return {customerName, customerEmail, projectDetails,id,createdAt,updatedAt,totalCents,subtotalCents,discountCents,discountSummary,lineItems,custom,
    ...summary(p),payments:p.attempts.filter(a=>!["reserved","open","expired","failed"].includes(a.state)).map(a=>({
      id:a.id,amountCents:a.amountCents,creditedCents:a.creditedCents||0,state:a.state,
      date:a.paidAt||a.createdAt,refundedCents:a.refundedCents||0,method:a.method||"Stripe"
    })),pendingAmountCents:activeAttempt(p)?.amountCents||0};
}
// Private studio workflow is deliberately separate from payment eligibility.
export const WORK_STATUSES = Object.freeze(["Not scheduled","Waiting on files","Ready to mix","In progress","Revisions","Complete"]);
export function validateWorkflow(workStatus,dueDate) {
  if(!WORK_STATUSES.includes(workStatus))throw new ProjectError("Choose a valid work status.");
  if(dueDate!==null && (typeof dueDate!=="string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
    !Number.isFinite(Date.parse(dueDate+"T12:00:00Z")) || new Date(dueDate+"T12:00:00Z").toISOString().slice(0,10)!==dueDate ||
    dueDate<"1000-01-01" || dueDate>"9998-12-31"))
    throw new ProjectError("Enter a valid deadline or leave it blank.");
  return {workStatus,dueDate};
}
export function studioWorkflow(p) {
  return {workStatus:p.workflow?.workStatus ?? "Not scheduled",dueDate:p.workflow?.dueDate ?? null};
}
export function adminProject(p,url) {
  return {...publicProject(p),...studioWorkflow(p),url};
}
export function reconcileAttempt(project,attempt,session) {
  const a={...attempt};
  if (session.metadata?.project_id!==project.id || session.metadata?.attempt_id!==attempt.id ||
      session.currency!=="usd" || session.amount_total!==attempt.amountCents) {
    return {...a,state:"review",creditedCents:0};
  }
  const pi=typeof session.payment_intent==="object"&&session.payment_intent;
  const charge=pi&&typeof pi.latest_charge==="object"&&pi.latest_charge;
  if (pi?.status==="succeeded"&&session.payment_status==="paid") {
    if (!charge || pi.amount_received!==attempt.amountCents || charge.currency!=="usd" || !charge.paid ||
        !validCents(charge.amount_refunded) || charge.amount_refunded>attempt.amountCents) return {...a,state:"review",creditedCents:0};
    const refundedCents=charge.amount_refunded;
    return {...a,state:charge.disputed?"review":refundedCents===attempt.amountCents?"refunded":refundedCents>0?"partial refund":"paid",
      refundedCents,creditedCents:charge.disputed?0:attempt.amountCents-refundedCents,paidAt:new Date(charge.created*1000).toISOString()};
  }
  if (session.status==="expired") return {...a,state:"expired",creditedCents:0};
  if (session.status==="open") return {...a,state:"open",creditedCents:0};
  if (session.status==="complete" && ["canceled","requires_payment_method"].includes(pi?.status))
    return {...a,state:"failed",creditedCents:0};
  return {...a,state:"processing",creditedCents:0};
}
