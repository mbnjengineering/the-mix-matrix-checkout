// Date-only deadlines use the studio's Atlanta time zone, not UTC midnight.
export const WORK_STATUSES=["Not scheduled","Waiting on files","Ready to mix","In progress","Revisions","Complete"];
export function todayInStudio(now=new Date()){
  const parts=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(now);
  const part=t=>parts.find(p=>p.type===t).value;
  return part("year")+"-"+part("month")+"-"+part("day");
}
export function addDays(date,days){
  const d=new Date(date+"T12:00:00Z");
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
export function dateLabel(date){
  return new Intl.DateTimeFormat("en-US",{month:"short",day:"numeric",year:"numeric",timeZone:"UTC"}).format(new Date(date+"T12:00:00Z"));
}
export function deadlineState(p,today=todayInStudio()){
  if(p.workStatus==="Complete")return "complete";
  if(!p.dueDate)return "unscheduled";
  if(p.dueDate<today)return "overdue";
  if(p.dueDate===today)return "today";
  if(p.dueDate<=addDays(today,7))return "upcoming";
  return "scheduled";
}
export function byDeadline(a,b){
  const completeA=a.workStatus==="Complete",completeB=b.workStatus==="Complete";
  if(completeA!==completeB)return completeA?1:-1;
  if(completeA)return 0;
  if(a.dueDate===b.dueDate)return 0;
  if(!a.dueDate)return 1;
  if(!b.dueDate)return -1;
  return a.dueDate.localeCompare(b.dueDate);
}
export function calendarLink(p){
  if(!p.dueDate||p.workStatus==="Complete")return null;
  const url=new URL("https://calendar.google.com/calendar/render");
  const title="Mix Matrix deadline: "+p.customerName+" · "+p.lineItems.map(i=>i.name+" × "+i.quantity).join(", ");
  url.search=new URLSearchParams({action:"TEMPLATE",text:title.slice(0,240),
    dates:p.dueDate.replaceAll("-","")+"/"+addDays(p.dueDate,1).replaceAll("-",""),
    details:"Private studio deadline. Manage the project in https://themixmatrixcheckout.netlify.app/admin.html",
    ctz:"America/New_York"});
  return url.toString();
}
