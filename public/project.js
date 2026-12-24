const $=id=>document.getElementById(id);
const money=c=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(c/100);
const dollars=c=>(c/100).toFixed(2);
const parseCents=raw=>/^\d+(?:\.\d{1,2})?$/.test(String(raw).trim())?Math.round(Number(raw)*100):NaN;
const formatDate=iso=>new Date(iso).toLocaleDateString("en-US",{month:"short",day:"numeric",year:"numeric"});
let credentials,project,initial=true,busy=false;
function access(raw) {
  if(typeof raw!=="string")return null;
  let fragment=raw.trim();
  if(fragment.startsWith("https://")||fragment.startsWith("http://")){
    try {const url=new URL(fragment);if(url.origin!==location.origin||!["/project.html","/project"].includes(url.pathname))return null;fragment=url.hash.slice(1);}catch{return null;}
  }else fragment=fragment.replace(/^#/,"");
  const match=/^([a-f0-9]{32})\.([a-f0-9]{64})$/.exec(fragment);
  return match?{id:match[1],token:match[2]}:null;
}
function message(text){$("message").textContent=text;}
async function api(action,extra={}) {
  const res=await fetch("/api/projects",{method:"POST",headers:{"Content-Type":"application/json"},cache:"no-store",
    body:JSON.stringify({action,...credentials,...extra})});
  const data=await res.json();
  if(!res.ok)throw new Error(data.error||"Unable to verify project.");
  return data;
}
function node(tag,text,className){
  const element=document.createElement(tag);
  element.textContent=text;
  if(className)element.className=className;
  return element;
}
function row(label,amount,cls="line-item"){
  const el=document.createElement("div");el.className=cls;el.append(node("span",label),node("span",amount));return el;
}
function history(p){
  const el=$("history");el.replaceChildren();
  if(!p.payments.length){el.append(node("p","No completed payments yet.","policy-note"));return;}
  const table=document.createElement("table");table.className="portal-table";
  const head=document.createElement("tr");for(const text of ["Date","Status","Net payment"])head.append(node("th",text));
  const thead=document.createElement("thead");thead.append(head);table.append(thead);
  const body=document.createElement("tbody");
  for(const a of [...p.payments].reverse()){
    const tr=document.createElement("tr"),status=node("td",a.state==="review"?"Needs review":a.state.charAt(0).toUpperCase()+a.state.slice(1));
    if(a.method==="Owner recorded")status.append(node("small","Recorded by The Mix Matrix"));
    if(a.refundedCents)status.append(node("small",money(a.refundedCents)+" refunded"));
    if(a.state==="processing")status.append(node("small","Not counted until Stripe confirms"));
    tr.append(node("td",formatDate(a.date)),status,node("td",money(a.creditedCents)));body.append(tr);
  }
  table.append(body);el.append(table);
}
function render(p){
  project=p;$("access-panel").hidden=true;$("project-panel").hidden=false;
  $("status").textContent=p.status;
  $("project-total").textContent=money(p.totalCents);$("paid").textContent=money(p.paidCents);
  $("balance").textContent=money(p.balanceCents);$("deposit-needed").textContent=money(p.depositRemainingCents);
  const progress=Math.min(100,Math.round(p.paidCents/p.totalCents*100));
  $("fill").style.width=progress+"%";$("progress").setAttribute("aria-valuenow",progress);
  $("status-note").textContent=p.review?"Your payment needs review. Contact The Mix Matrix before starting another payment.":p.canDeliver?"Paid in full. Final delivery is eligible after project approval.":p.canStart?"Your 50% deposit requirement is satisfied. Work can begin once your files are received and scheduling is confirmed.":"Work begins after the full 50% deposit and required files have been received. Final delivery requires full payment.";
  const uploadPanel=$("upload-panel");
  if(uploadPanel)uploadPanel.hidden=!(Number.isSafeInteger(p.paidCents)&&p.paidCents>0&&!p.review);
  const breakdown=$("breakdown");breakdown.replaceChildren();
  for(const item of p.lineItems)breakdown.append(row(item.name+" × "+item.quantity,money(item.amountCents)));
  breakdown.append(row(p.discountSummary||"Eligible savings",p.discountCents?"−"+money(p.discountCents):money(0),"total-row"),row("Agreed project total",money(p.totalCents),"total-row grand-total"));
  history(p);
  $("pay-panel").hidden=p.review||(!p.hasPending&&p.balanceCents===0);
  $("amount").max=dollars(p.balanceCents);
  $("amount-buttons").hidden=p.hasPending;$("amount").disabled=p.hasPending;
  $("deposit-button").hidden=p.depositRemainingCents<50;
  $("deposit-button").textContent="Pay remaining deposit · "+money(p.depositRemainingCents);
  $("full-button").textContent="Pay full balance · "+money(p.balanceCents);
  $("cancel-pending").hidden=!p.hasPending;
  $("pay").textContent=p.hasPending?"Resume pending secure checkout":"Continue to secure payment";
  $("payment-message").textContent=p.hasPending?"A payment of "+money(p.pendingAmountCents)+" is already pending. Resume it or cancel the open checkout before changing the amount.": "Choose any amount of $0.50 or more up to the remaining balance. Your discount and original total stay locked in.";
  if(p.hasPending)$("amount").value=dollars(p.pendingAmountCents);
  else if(initial){
    let amount;
    try {amount=Number(sessionStorage.getItem("mm-project-due:"+p.id));sessionStorage.removeItem("mm-project-due:"+p.id);}catch{}
    $("amount").value=dollars(Number.isSafeInteger(amount)&&amount>=50&&amount<=p.balanceCents?amount:(p.depositRemainingCents>=50?p.depositRemainingCents:p.balanceCents));
  }else if(parseCents($("amount").value)>p.balanceCents||!$("amount").value) $("amount").value=dollars(p.balanceCents);
  initial=false;
}
async function refresh(){
  if(busy)return;
  busy=true;$("refresh").disabled=true;message("Checking Stripe for your latest balance…");
  try{render((await api("get")).project);message("");}
  catch(e){message(e.message);$("access-panel").hidden=false;}
  finally{busy=false;$("refresh").disabled=false;}
}
$("access-form").addEventListener("submit",e=>{
  e.preventDefault();const value=access($("access-link").value);
  if(!value){message("Please paste a valid project link from this website.");return;}
  location.hash=value.id+"."+value.token;location.reload();
});
$("copy-link").addEventListener("click",async()=>{
  try{await navigator.clipboard.writeText(location.origin+"/project.html#"+credentials.id+"."+credentials.token);message("Private project link copied.");}
  catch{message("Copy the address in your browser and keep it private.");}
});
$("refresh").addEventListener("click",refresh);
$("deposit-button").addEventListener("click",()=>$("amount").value=dollars(project.depositRemainingCents));
$("full-button").addEventListener("click",()=>$("amount").value=dollars(project.balanceCents));
$("pay-form").addEventListener("submit",async e=>{
  e.preventDefault();if(busy||!project)return;
  const amount=project.hasPending?project.pendingAmountCents:parseCents($("amount").value);
  if(!Number.isSafeInteger(amount)||amount<50||(!project.hasPending&&(amount>project.balanceCents||(project.balanceCents-amount>0&&project.balanceCents-amount<50)))){
    message("Enter a valid amount of at least $0.50, without exceeding the balance or leaving less than $0.50.");return;
  }
  busy=true;$("pay").disabled=true;message("Preparing secure Stripe checkout…");
  try{const r=await api("pay",{amountCents:amount});location.assign(r.url);}
  catch(e){message(e.message);busy=false;$("pay").disabled=false;}
});
$("cancel-pending").addEventListener("click",async()=>{
  if(busy)return;busy=true;$("cancel-pending").disabled=true;
  try{const r=await api("cancel");render(r.project);message(r.project.hasPending?"Stripe is still processing your payment.":"Pending checkout cleared.");}
  catch(e){message(e.message);}
  finally{busy=false;$("cancel-pending").disabled=false;}
});
credentials=access(location.hash);
if(credentials){
  const returned=new URLSearchParams(location.search).get("checkout");
  // Drop the informational return query; the private fragment stays available to bookmark.
  if(returned)window.history.replaceState(null,"",location.pathname+location.hash);
  await refresh();
  if(returned==="returned"&&project)message("Back from Stripe. The displayed balance reflects verified payment status, not the redirect alone.");
  else if(returned==="cancelled"&&project)message("Checkout cancelled. Your saved project is still available.");
}else{$("access-panel").hidden=false;}
