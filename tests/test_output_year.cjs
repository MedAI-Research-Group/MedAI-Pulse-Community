const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');

async function run(){
 const submit={};
 const form={dataset:{},elements:{type:{value:'专利'}},querySelector:selector=>selector==='.out-type-fields'?{}:submit};
 const editor={showModal(){},close(){}};
 const fields={};
 const detail={querySelector:()=>null};
 const dom={'#page':{},'#out-editor-form':form,'#out-editor-fields':fields,'#out-editor-title':{},'#out-editor-error':{},'#out-detail':{showModal(){}},'#out-detail-content':detail};
 const context=vm.createContext({window:{},FormData:class {constructor(){return new Map([['title','未标注日期的专利'],['year','']]);}},document:{
  querySelector:selector=>dom[selector],
  createElement:()=>({}),
  body:{appendChild(){dom['#out-editor']=editor}},
 }});
 vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/outputs.js'),'utf8'),context);
 const item={id:'patent',title:'未标注日期的专利',type:'专利',year:'',stage:'技术交底',_can_edit:true,tasks:[],history:[],attachments:[],details:{}};
 let request;
 const outputs=context.window.MedAIOutputs;
 outputs.render({state:{outputs:[item],output_workflows:{专利:{stages:['技术交底'],fields:[]}},output_completed_stages:[]},user:{name:'测试用户'},query:'',
  async collectAttachments(){return []},async api(url,options){request={url,options};return {id:item.id}},async refresh(){},toast(){},
 });
 outputs.openDetail(item.id);
 await detail.onclick({target:{closest:()=>({dataset:{},hasAttribute:name=>name==='data-out-edit'})}});
 assert.match(fields.innerHTML,/name="year" value=""/);
 assert.doesNotMatch(fields.innerHTML,/name="year"[^>]*required/);
 await form.onsubmit({preventDefault(){},currentTarget:form});
 assert.equal(request.url,'/records/outputs/patent');
 assert.equal(request.options.method,'PUT');
 assert.equal(Object.hasOwn(request.options.body,'year'),false);
 console.log('OUTPUT_UNKNOWN_YEAR_OK');
}
run().catch(error=>{console.error(error);process.exitCode=1});
