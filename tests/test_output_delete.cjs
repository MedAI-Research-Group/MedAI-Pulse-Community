const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

async function run(){
 const dom=new Map();
 const node=selector=>{
  if(!dom.has(selector))dom.set(selector,{innerHTML:'',open:false,querySelector(){return null},showModal(){this.open=true},close(){this.open=false}});
  return dom.get(selector);
 };
 node('#page');
 const prompts=[],calls=[],toasts=[];
 let confirmed=false,fail=false,refreshes=0,pending=null;
 const context=vm.createContext({window:{},document:{
  querySelector:selector=>dom.get(selector)||null,
  createElement:()=>({innerHTML:''}),
  body:{appendChild(){for(const id of ['#out-editor','#out-editor-form','#out-detail','#out-detail-content'])node(id)}},
 },confirm(message){prompts.push(message);return confirmed}});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/outputs.js'),'utf8'),context);
 const makeItem=(id,editable)=>({id,title:'测试成果 '+id,type:'论文',stage:'撰写',responsible:'测试学生',_can_edit:editable,tasks:[],history:[],attachments:[],details:{}});
 const renderContext={state:{outputs:[makeItem('owned',true),makeItem('readonly',false)],members:[],
  output_workflows:{论文:{stages:['撰写','发表'],fields:[],authors_label:'作者顺序'}},
  output_other_workflow:{stages:['准备中']},output_completed_stages:['发表']},user:{name:'测试管理员',role:'teacher'},query:'',
  toast:message=>toasts.push(message),
  async api(url,options){calls.push({url,method:options.method});if(pending)await pending;if(fail)throw Error('无权删除');renderContext.state.outputs=renderContext.state.outputs.filter(item=>url!='/records/outputs/'+item.id)},
  async refresh(){refreshes++;context.window.MedAIOutputs.render(renderContext)},
 };
 const render=()=>context.window.MedAIOutputs.render(renderContext);
 const button=dataset=>({dataset,disabled:false,hasAttribute(name){return Object.prototype.hasOwnProperty.call(this.dataset,name.replace(/^data-/,'').replace(/-([a-z])/g,(_,c)=>c.toUpperCase()))}});
 const click=target=>node('#page').onclick({target:{closest:()=>target}});
 render();
 assert.match(node('#page').innerHTML,/data-out-delete="owned"/);
 assert.doesNotMatch(node('#page').innerHTML,/data-out-delete="readonly"/);
 await click(button({outDelete:'readonly'}));
 assert.equal(prompts.length,0);
 const remove=button({outDelete:'owned'});
 await click(remove);
 assert.match(prompts[0],/测试成果 owned/);
 assert.match(prompts[0],/过程记录、待办任务和附件关联/);
 assert.equal(calls.length,0,'Cancel must not send a deletion request');
 confirmed=true;fail=true;
 await click(remove);
 assert.equal(refreshes,0);
 assert.equal(renderContext.state.outputs.length,2);
 assert.equal(remove.disabled,false);
 assert.equal(toasts.at(-1),'无权删除');
 fail=false;
 await click(button({outView:'board'}));
 assert.match(node('#page').innerHTML,/data-out-delete="owned"/);
 assert.doesNotMatch(node('#page').innerHTML,/data-out-delete="readonly"/);
 await click(button({outDetail:'owned'}));
 assert.equal(node('#out-detail').open,true);
 assert.match(node('#out-detail-content').innerHTML,/>删除成果<\/button>/);
 let release;
 pending=new Promise(resolve=>release=resolve);
 const detailDelete=button({outDelete:'owned'});
 const deletion=node('#out-detail-content').onclick({target:{closest:()=>detailDelete}});
 assert.equal(detailDelete.disabled,true);
 const before=calls.length;
 await click(button({outDelete:'owned'}));
 assert.equal(calls.length,before,'Repeated clicks must not send a second request');
 release();await deletion;
 assert.equal(node('#out-detail').open,false);
 assert.equal(detailDelete.disabled,false);
 assert.equal(refreshes,1);
 assert.equal(toasts.at(-1),'成果已删除');
 assert.deepEqual(renderContext.state.outputs.map(item=>item.id),['readonly']);
 assert.equal(calls.at(-1).url,'/records/outputs/owned');
 assert.equal(calls.at(-1).method,'DELETE');
 assert.doesNotMatch(node('#page').innerHTML,/data-out-detail="owned"/);
 console.log('OUTPUT_DELETE_OK');
}
run().catch(error=>{console.error(error);process.exitCode=1});
