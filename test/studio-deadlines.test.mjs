import test from "node:test";
import assert from "node:assert/strict";
import {WORK_STATUSES, todayInStudio, addDays, deadlineState, byDeadline, calendarLink} from "../public/studio-deadlines.js";
import {WORK_STATUSES as serverStatuses} from "../netlify/functions/lib/project-core.mjs";

test("admin form and server use the same workflow states",()=>assert.deepEqual(WORK_STATUSES,serverStatuses));
test("deadline states respect Atlanta dates and completed work is not overdue",()=>{
  assert.equal(todayInStudio(new Date("2027-01-02T02:00:00Z")),"2027-01-01");
  const today="2027-01-01",state=(dueDate,workStatus="In progress")=>deadlineState({dueDate,workStatus},today);
  assert.equal(state("2026-12-31"),"overdue");
  assert.equal(state(today),"today");
  assert.equal(state("2027-01-08"),"upcoming");
  assert.equal(state("2027-01-09"),"scheduled");
  assert.equal(state(null),"unscheduled");
  assert.equal(state("2026-12-31","Complete"),"complete");
});
test("active deadlines sort earliest first, unscheduled next, completed last",()=>{
  const list=[{id:1,dueDate:null},{id:2,dueDate:"2027-01-02"},{id:3,dueDate:"2026-12-31",workStatus:"Complete"},{id:4,dueDate:"2027-01-01"}];
  assert.deepEqual(list.sort(byDeadline).map(p=>p.id),[4,2,1,3]);
});
test("calendar link prefills an all-day deadline, no customer contact or payment details",()=>{
  const project={customerName:"Test & Artist",customerEmail:"private@example.invalid",lineItems:[{name:"Mastering",quantity:2}],
    totalCents:10000,url:"https://example.invalid/project.html#secret",dueDate:"2027-12-31",workStatus:"In progress"};
  const link=new URL(calendarLink(project));const q=link.searchParams;
  assert.equal(link.origin,"https://calendar.google.com");
  assert.equal(q.get("action"),"TEMPLATE");
  assert.equal(q.get("dates"),"20271231/20280101");
  assert.equal(q.get("ctz"),"America/New_York");
  assert.match(q.get("text"),/Test & Artist/);
  assert.equal(q.get("add"),null);assert.ok(!link.href.includes("secret"));assert.ok(!link.href.includes("private%40"));assert.ok(!link.href.includes("10000"));
  assert.equal(calendarLink({...project,workStatus:"Complete"}),null);
  assert.equal(calendarLink({...project,dueDate:null}),null);
  assert.equal(addDays("2028-02-29",1),"2028-03-01");
});
