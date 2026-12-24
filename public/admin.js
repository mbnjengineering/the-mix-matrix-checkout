import {WORK_STATUSES, todayInStudio, deadlineState, byDeadline, dateLabel, calendarLink} from "./studio-deadlines.js";
const $=id=>document.getElementById(id);
const money=c=>new Intl.NumberFormat("en-US",{style:"currency",currency:"USD"}).format(c/100);
const monthKey=date=>new Intl.DateTimeFormat("en-CA",{timeZone:"America/New_York",year:"numeric",month:"2-digit"}).format(new Date(date));
let key="",projects=[],busy=false,customNonce,selectedId;
const message=s=>$("message").textContent=s;
const randomKey=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("");
async function api(action,data={}){
  const res=await fetch("/api/projects",{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+key},
    cache:"no-store",body:JSON.stringify({action,...data})});
  const value=await res.json();if(!res.ok)throw new Error(value.error||"Request failed.");return value;
}
function el(tag,text){const n=document.createElement(tag);n.textContent=text;return n;}
function button(text,fn){
  const b=el("button",text);b.type="button";b.className="secondary-button";b.addEventListener("click",fn);return b;
}
function setMetric(id,value){$(id).textContent=value;}
function render(){
  let total=0,paid=0,owed=0,ready=0,month=0;
  const now=monthKey(new Date());
  for(const p of projects){
    total+=p.totalCents;paid+=p.paidCents;owed+=p.balanceCents;ready+=p.canStart?1:0;
    for(const a of p.payments)if(monthKey(a.date)===now)month+=a.creditedCents;
  }
  setMetric("booked",money(total));setMetric("collected",money(paid));setMetric("outstanding",money(owed));
  setMetric("ready",String(ready));setMetric("month",money(month));setMetric("goal",money(Math.max(0,200000-month)));
  const today=todayInStudio(),filter=$("filter").value,workFilter=$("work-filter").value,search=$("search").value.trim().toLowerCase();
  const counts=projects.reduce((c,p)=>{const state=deadlineState(p,today);c[state]=(c[state]||0)+1;return c;},{});
  const overdue=counts.overdue||0,dueSoon=(counts.today||0)+(counts.upcoming||0);
  $("deadline-summary").textContent=overdue+" overdue · "+dueSoon+" due in the next 7 days · "+(counts.unscheduled||0)+" with no deadline";
  $("deadline-summary").classList.toggle("deadline-overdue",overdue>0);
  const matchesWork=p=>{const state=deadlineState(p,today);return !workFilter||
    (workFilter==="active"?state!=="complete":workFilter==="upcoming"?["today","upcoming"].includes(state):state===workFilter);};
  const rows=$("rows");rows.replaceChildren();
  const shown=projects.filter(p=>matchesWork(p)&&(!filter||p.status===filter)&&(!search||[p.customerName,p.customerEmail,p.id,p.projectDetails,...p.lineItems.map(i=>i.name)].join(" ").toLowerCase().includes(search))).sort(byDeadline);
  $("empty").hidden=shown.length>0;
  for(const p of shown){
    const tr=document.createElement("tr"),name=el("td",p.customerName);
    name.append(el("small",p.customerEmail),el("small",p.lineItems.map(i=>i.name+" × "+i.quantity).join(", ")));
    const work=el("td",p.workStatus||"Not scheduled"),state=deadlineState(p,today);
    const due=el("small",p.dueDate?(state==="overdue"?"Overdue · ":state==="today"?"Due today · ":"Due ")+dateLabel(p.dueDate):"No deadline");
    if(state==="overdue")due.className="deadline-overdue";
    if(state==="today")due.className="deadline-today";
    if(state==="complete"&&p.dueDate)due.textContent="Completed · deadline "+dateLabel(p.dueDate);
    work.append(due);
    const status=el("td",p.status);if(p.hasPending)status.append(el("small","Payment pending"));
    const actions=document.createElement("td");
    actions.append(button("Details",()=>detail(p)),button("Copy link",async()=>{
      try{await navigator.clipboard.writeText(p.url);message("Copied the private project link for "+p.customerName+".");}catch{message("Open Details to view the private project link.");detail(p);}
    }),button("Verify",()=>verify(p.id)));
    tr.append(name,work,el("td",money(p.totalCents)),el("td",money(p.paidCents)),el("td",money(p.balanceCents)),status,actions);rows.append(tr);
  }
}
function updateCalendarButton(p){
  const a=$("add-calendar"),url=calendarLink(p);
  a.hidden=!url;if(url)a.href=url;else a.removeAttribute("href");
}
for(const status of WORK_STATUSES){const opt=el("option",status);$("work-status").append(opt);}
function detail(p){
  selectedId=p.id;$("selected").hidden=false;$("selected-title").textContent=p.customerName+" · "+p.status;
  $("selected-details").textContent=p.projectDetails+"\n\n"+(p.discountSummary||"No discount")+"\nProject ID: "+p.id;
  $("work-status").value=p.workStatus||"Not scheduled";$("due-date").value=p.dueDate||"";updateCalendarButton(p);
  const box=$("selected-payments");box.replaceChildren();
  const a=el("a",p.url);a.href=p.url;a.className="admin-link";a.target="_blank";a.rel="noreferrer";box.append(a);
  for(const payment of p.payments){
    box.append(el("p",new Date(payment.date).toLocaleDateString()+" · "+payment.state+" · "+payment.method+" · "+money(payment.creditedCents)+(payment.refundedCents?" · refunded "+money(payment.refundedCents):"")));
  }
  if(!p.payments.length)box.append(el("p","No completed payments."));
  for(const payment of p.payments.filter(a=>a.method==="Owner recorded"&&a.state!=="voided")){
    box.append(button("Void manual record · "+money(payment.creditedCents),async()=>{
      if(!window.confirm("Void this ledger entry? This does not refund or move money."))return;
      await record("admin-void",{id:p.id,paymentId:payment.id,confirmed:true});
    }));
  }
  if(p.balanceCents>0){
    const reminder=el("a","Draft payment reminder");
    reminder.className="secondary-button";
    reminder.href="mailto:"+encodeURIComponent(p.customerEmail)+"?subject="+encodeURIComponent("The Mix Matrix project payment")+"&body="+encodeURIComponent("Hi "+p.customerName+",\n\nJust a quick reminder that your remaining project balance is "+money(p.balanceCents)+". You can view your project and make a payment using your private link:\n"+p.url+"\n\nThank you,\nNick");
    box.append(reminder);
  }
  $("selected").scrollIntoView({block:"nearest"});
}
$("workflow-form").addEventListener("submit",async e=>{
  e.preventDefault();if(busy||!selectedId)return;
  const id=selectedId,workStatus=$("work-status").value,dueDate=$("due-date").value||null;
  busy=true;$("save-workflow").disabled=true;message("Saving studio workflow…");
  try{
    const {project}=await api("admin-workflow",{id,workStatus,dueDate});
    projects=projects.map(p=>p.id===id?project:p);render();
    if(selectedId===id){$("work-status").value=project.workStatus;$("due-date").value=project.dueDate||"";updateCalendarButton(project);}
    message("Work status and deadline saved. No client was notified.");
  }catch(e){message(e.message);}finally{busy=false;$("save-workflow").disabled=false;}
});
for(const id of ["work-status","due-date"])$(id).addEventListener("change",()=>{
  // Only offer a calendar event for the last saved deadline, not unsaved edits.
  $("add-calendar").hidden=true;
});
async function record(action,data){if(busy)return;busy=true;message("Updating payment records…");
  try{const {project}=await api(action,data);projects=projects.map(p=>p.id===project.id?project:p);render();detail(project);$("external-form").reset();message("Ledger updated. No transaction was made.");}
  catch(e){message(e.message);}finally{busy=false;}
}
$("external-form").addEventListener("submit",e=>{e.preventDefault();if(!selectedId)return;
  const raw=$("external-amount").value;if(!/^\d+(?:\.\d{1,2})?$/.test(raw)){message("Enter a valid amount.");return;}
  record("admin-record",{id:selectedId,amountCents:Math.round(Number(raw)*100),reference:$("external-ref").value,paidDate:$("external-date").value,confirmed:$("external-confirm").checked});
});
async function verify(id){
  if(busy)return;busy=true;message("Checking Stripe…");
  try{const {project}=await api("admin-refresh",{id});projects=projects.map(p=>p.id===id?project:p);render();detail(project);message("Stripe balance rechecked.");}
  catch(e){message(e.message);}finally{busy=false;}
}
async function reload(){
  if(busy)return;busy=true;message("Loading project records…");
  try {const r=await api("admin-list");projects=r.projects;
    $("mode").textContent=r.mode==="test"?"Stripe test mode — no real charges":"Live project records";
    $("login-form").hidden=true;$("dashboard").hidden=false;render();
    if(selectedId){const selected=projects.find(p=>p.id===selectedId);if(selected)detail(selected);else {$("selected").hidden=true;selectedId=null;}}
    message("");
  }catch(e){message(e.message);if($("dashboard").hidden)key="";}
  finally{busy=false;}
}
$("login-form").addEventListener("submit",e=>{e.preventDefault();key=$("admin-key").value;$("admin-key").value="";reload();});
$("reload").addEventListener("click",reload);
$("logout").addEventListener("click",()=>location.reload());
$("search").addEventListener("input",render);$("filter").addEventListener("change",render);
$("work-filter").addEventListener("change",render);
for(const [id,value] of [["show-overdue","overdue"],["show-active","active"]])$(id).addEventListener("click",()=>{
  $("work-filter").value=value;$("search").value="";$("filter").value="";render();
});
$("custom-form").addEventListener("submit",async e=>{
  e.preventDefault();if(busy)return;busy=true;$("create-custom").disabled=true;customNonce ||= randomKey();message("Creating quote…");
  try{
    const raw=$("custom-total").value;
    if(!/^\d+(?:\.\d{1,2})?$/.test(raw))throw new Error("Enter a valid dollar amount.");
    const r=await api("admin-custom",{bookingKey:customNonce,customerName:$("custom-name").value,customerEmail:$("custom-email").value,
      title:$("custom-title").value,amountCents:Math.round(Number(raw)*100),projectDetails:$("custom-details").value});
    projects=[r.project,...projects.filter(p=>p.id!==r.project.id)];render();$("custom-form").reset();customNonce=null;
    const a=$("custom-link");a.href=r.project.url;a.textContent="Private client link: "+r.project.url;a.hidden=false;
    message("Custom quote created. Share the private link with your client.");
  }catch(e){message(e.message);}finally{busy=false;$("create-custom").disabled=false;}
});
function csvCell(v){let s=String(v??"");if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
$("export").addEventListener("click",()=>{
  const lines=[["Project ID","Client","Email","Services","Total USD","Net paid USD","Outstanding USD","Deposit remaining USD","Payment status","Work status","Deadline"]];
  for(const p of projects)lines.push([p.id,p.customerName,p.customerEmail,p.lineItems.map(i=>i.name+" x"+i.quantity).join("; "),(p.totalCents/100).toFixed(2),(p.paidCents/100).toFixed(2),(p.balanceCents/100).toFixed(2),(p.depositRemainingCents/100).toFixed(2),p.status,p.workStatus,p.dueDate||""]);
  const url=URL.createObjectURL(new Blob([lines.map(l=>l.map(csvCell).join(",")).join("\r\n")],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");a.href=url;a.download="mix-matrix-project-balances.csv";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
});
