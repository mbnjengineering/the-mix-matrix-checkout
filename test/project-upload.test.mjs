import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
const html=await readFile(new URL("../public/project.html",import.meta.url),"utf8");
const source=await readFile(new URL("../public/project.js",import.meta.url),"utf8");
function element(){
 return {hidden:true,value:"",style:{},textContent:"",children:[],listeners:{},
   addEventListener(name,fn){this.listeners[name]=fn;},
   setAttribute(){},replaceChildren(){this.children=[];},append(...items){this.children.push(...items);}
 };
}
async function simulate(p){
 const elements=new Map();
 const get=id=>{if(!elements.has(id))elements.set(id,element());return elements.get(id);};
 let response=p;
 const ctx={document:{getElementById:get,createElement:element},location:{origin:"https://example.invalid",pathname:"/project.html",hash:"#"+("a".repeat(32))+"."+("b".repeat(64)),search:"?checkout=returned"},window:{history:{replaceState(){}}},sessionStorage:{getItem(){return null},removeItem(){}},fetch:async()=>({ok:true,json:async()=>({project:response})}),console,URL,URLSearchParams};
 await vm.runInNewContext("(async()=>{"+source+"\n})()",ctx);
 return {get,async refresh(next){response=next;await get("refresh").listeners.click();}};
}
const project=(paidCents,review=false)=>({id:"a".repeat(32),status:paidCents===10000?"Paid in full":paidCents>=5000?"Deposit met":"Awaiting deposit",totalCents:10000,paidCents,balanceCents:10000-paidCents,depositRemainingCents:Math.max(0,5000-paidCents),discountCents:0,discountSummary:"",review,canStart:paidCents>=5000&&!review,canDeliver:paidCents===10000&&!review,lineItems:[],payments:[],hasPending:false});
test("Dropbox file request opens separately without leaking the private project URL",()=>{
 assert.match(html,/<section[^>]*id="upload-panel"[^>]*hidden/);
 assert.match(html,/<a[^>]*href="https:\/\/www\.dropbox\.com\/request\/cptimvvmgiw2dcktxdt1"[^>]*target="_blank"[^>]*rel="noopener noreferrer"[^>]*referrerpolicy="no-referrer"/);
});
test("upload remains hidden when payment is unpaid or under review",async()=>{
 for(const p of [project(0),project(1000,true)]){
   const {get}=await simulate(p);assert.equal(get("upload-panel").hidden,true);
 }
});
test("verified partial payment reveals file upload and leaves payment options available; full settlement keeps upload visible",async()=>{
 const {get,refresh}=await simulate(project(1000));assert.equal(get("upload-panel").hidden,false);assert.equal(get("pay-panel").hidden,false);
 await refresh(project(10000));assert.equal(get("upload-panel").hidden,false);assert.equal(get("pay-panel").hidden,true);
 await refresh(project(0));assert.equal(get("upload-panel").hidden,true);
});
