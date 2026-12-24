import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFile} from "node:fs/promises";
import * as dates from "../public/studio-deadlines.js";

const html=await readFile(new URL("../public/admin.html",import.meta.url),"utf8");
const source=(await readFile(new URL("../public/admin.js",import.meta.url),"utf8")).replace(/^import[^\n]*\n/,"");
function element(){
  return {hidden:true,value:"",textContent:"",children:[],listeners:{},classList:{toggle(){}},
    addEventListener(name,fn){this.listeners[name]=fn;},replaceChildren(){this.children=[];},append(...items){this.children.push(...items);},
    scrollIntoView(){},removeAttribute(name){delete this[name];},reset(){}
  };
}
const createProject=(id,workStatus,dueDate)=>({id,customerName:"Test "+id,customerEmail:"test@example.invalid",projectDetails:"Test project",
  url:"https://example.invalid/project.html#secret",lineItems:[{name:"Mixing",quantity:1}],totalCents:10000,paidCents:5000,balanceCents:5000,
  depositRemainingCents:0,canStart:true,status:"Deposit met",payments:[],workStatus,dueDate});
test("studio dashboard filters overdue, saves status/date and exposes calendar link only after saving",async()=>{
  const map=new Map(),ids=new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1]));
  const get=id=>{assert.ok(ids.has(id),"Missing HTML element "+id);if(!map.has(id))map.set(id,element());return map.get(id);};
  const today=dates.todayInStudio(),before=dates.addDays(today,-1),after=dates.addDays(today,3);
  const projects=[createProject("complete","Complete",before),createProject("unscheduled","Not scheduled",null),createProject("overdue","In progress",before)];
  const sent=[];
  const ctx={...dates,document:{getElementById:get,createElement:element},Intl,Date,URL,URLSearchParams,console,
    fetch:async(path,req)=>{
      const b=JSON.parse(req.body);sent.push(b);
      assert.equal(path,"/api/projects");assert.equal(req.headers.Authorization,"Bearer testkey");
      if(b.action==="admin-list")return {ok:true,json:async()=>({mode:"test",projects})};
      assert.equal(b.action,"admin-workflow");
      const p=projects.find(p=>p.id===b.id);Object.assign(p,{workStatus:b.workStatus,dueDate:b.dueDate});
      return {ok:true,json:async()=>({project:p})};
    }};
  vm.runInNewContext(source,ctx);
  get("admin-key").value="testkey";get("login-form").listeners.submit({preventDefault(){}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(get("deadline-summary").textContent,/^1 overdue/);
  assert.match(get("rows").children[0].children[0].textContent,/overdue/);
  get("show-overdue").listeners.click();
  assert.equal(get("rows").children.length,1);
  get("rows").children[0].children.at(-1).children[0].listeners.click();
  assert.equal(get("due-date").value,before);
  get("due-date").value=after;get("due-date").listeners.change();
  assert.equal(get("add-calendar").hidden,true);
  get("work-status").value="Revisions";
  await get("workflow-form").listeners.submit({preventDefault(){}});
  assert.equal(sent.at(-1).dueDate,after);
  assert.equal(sent.at(-1).workStatus,"Revisions");
  assert.equal(get("add-calendar").hidden,false);
  assert.match(new URL(get("add-calendar").href).searchParams.get("dates"),new RegExp(after.replaceAll("-","")));
  assert.match(get("deadline-summary").textContent,/^0 overdue/);
  assert.equal(get("rows").children.length,0);
  get("work-status").value="Complete";
  await get("workflow-form").listeners.submit({preventDefault(){}});
  assert.equal(get("add-calendar").hidden,true);
  assert.equal(sent.filter(x=>x.action==="admin-workflow").length,2);
});
