const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/conferences.js'),'utf8'),context);
const {remaining,resolve}=context.window.MedAIConferences;
const now=Date.parse('2026-11-04T00:00:00Z');
const left=remaining('2026-11-05T02:03:04Z',now);
assert.equal(left.state,'active');assert.equal(left.days,1);assert.equal(left.hours,2);assert.equal(left.minutes,3);assert.equal(left.seconds,4);
assert.equal(remaining('2026-11-04T00:00:00Z',now).state,'expired');
assert.equal(remaining('2026-11-03T00:00:00Z',now).state,'expired');
assert.equal(remaining(null,now).state,'pending');assert.equal(remaining('TBD',now).state,'pending');
const snapshot={title:'TESTCONF',deadline:'2026-11-10T12:00:00Z'};
const watch={mode:'auto',event_id:'deadline',snapshot};
const current=resolve(watch,{editions:[{id:'edition',title:'TESTCONF',events:[{id:'deadline',deadline:'2026-11-20T12:00:00Z'}]}]});
assert.equal(current.event.deadline,'2026-11-20T12:00:00Z');assert.equal(current.unavailable,false);
assert.equal(resolve(watch,{editions:[]}).event.deadline,snapshot.deadline);assert.equal(resolve(watch,{editions:[]}).unavailable,true);
assert.equal(resolve({...watch,mode:'manual'},{editions:[]}).unavailable,false);
assert.equal(snapshot.deadline,'2026-11-10T12:00:00Z');

async function checkEditor(){
 const year=new Date().getFullYear()+1;
 const originalTime=`${year}-11-10 12:00:42`;
 const saved={id:'saved-watch',mode:'auto',event_id:'saved-round',snapshot:{title:'TESTCONF',year,edition_key:'edition',label:'全文投稿截止',round_label:'第一轮',original_time:originalTime}};
 const edition={id:'edition',title:'TESTCONF',year,events:[{id:'saved-round',label:'全文投稿截止',round_label:'第一轮',original_time:originalTime}]};
 let catalog={editions:[edition]};
 const form={dataset:{},elements:{mode:{},note:{},keyword:{value:'TESTCONF'},filter_year:{value:String(year)},edition:{value:''},event_id:{value:''}}};
 const dialog={open:false,showModal(){this.open=true},close(){this.open=false}};
 const editor={},page={},preview={};
 const dom={'#conference-form':form,'#conference-dialog':dialog,'#conference-editor-fields':editor,'#page':page,'#conference-preview':preview,'#conference-editor-title':{},'#conference-error':{},'#conference-scope-fields':{}};
 context.document={querySelector:selector=>dom[selector]};
 context.setInterval=()=>1;
 context.clearInterval=()=>{};
 context.window.MedAIConferences.render({user:{role:'student',id:1,group_id:1},state:{conference_watches:[saved]},isActive:()=>true,api:async()=>catalog});
 await new Promise(resolve=>setImmediate(resolve));
 const click=dataset=>page.onclick({target:{closest:()=>({dataset,hasAttribute:name=>name==='data-conf-refresh'&&dataset.refresh})}});
 await click({confEdit:saved.id});
 assert.equal(form.elements.event_id.value,'saved-round');

 catalog={editions:[{...edition,events:[{id:'other-round',label:'全文投稿截止',round_label:'第二轮'}]}]};
 await click({refresh:true});
 assert.equal(form.elements.event_id.value,'saved-round');
 assert.match(form.elements.event_id.innerHTML,/value="other-round"/);
 assert.match(preview.innerHTML,/保留已保存的日期/);

 catalog={editions:[]};
 await click({refresh:true});
 assert.equal(form.elements.edition.value,'edition');
 assert.equal(form.elements.event_id.value,'saved-round');

 form.elements.mode.value='manual';
 form.elements.mode.onchange();
 assert.match(editor.innerHTML,new RegExp(`name="original_time" type="datetime-local" value="${year}-11-10T12:00:42" required step="1"`));
}
checkEditor().then(()=>console.log('CONFERENCE_COUNTDOWNS_OK')).catch(error=>{console.error(error);process.exitCode=1});
