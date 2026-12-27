const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/outputs.js'),'utf8'),context);
const items=[
 {id:'a',title:'论文一',type:'论文',group:'影像组',responsible:'小林',stage:'返修',year:2026,deadline:'2026-11-20',updated_at:'2026-11-04'},
 {id:'b',title:'专利一',type:'专利',group:'算法组',responsible:'小张',stage:'技术交底',year:2026,deadline:'2026-11-01'},
 {id:'c',title:'软著一',type:'软著',group:'',responsible:'小林',stage:'登记完成',year:2025,deadline:'2026-10-01'},
 {id:'d',title:'论文二',type:'论文',group:'影像组',responsible:'小张',stage:'撰写',year:2026},
];
const select=selection=>Array.from(context.window.MedAIOutputs.selectItems(items,selection,'',item=>item.stage==='登记完成','2026-11-04'),item=>item.id);
assert.deepEqual(select({type:'论文',group:'g:影像组',responsible:'小林',stage:'返修',year:'2026'}),['a']);
assert.deepEqual(select({attention:true}),['b']);
assert.deepEqual(select({group:'ungrouped'}),['c']);
assert.deepEqual(select({type:'论文',stage:'发表'}),[]);
assert.deepEqual(select({}),['b','a','d','c']);
assert.deepEqual(items.map(item=>item.id),['a','b','c','d']);
const search=context.window.MedAIOutputs.selectItems(items,{},'小林',item=>item.stage==='登记完成','2026-11-04');
assert.deepEqual(Array.from(search,item=>item.id),['a','c']);
// The explicit type selector must stay in sync with tabs, stages and creation.
const dom=new Map();
context.document={querySelector(selector){if(!dom.has(selector))dom.set(selector,{});return dom.get(selector);}};
const renderContext={state:{outputs:items.map(item=>({...item,tasks:[],history:[],attachments:[],details:{}})),members:[],output_workflows:{'论文':{stages:['撰写','返修','发表']},'专利':{stages:['技术交底','授权']},'软著':{stages:['开发中','登记完成']}},output_other_workflow:{stages:['准备中']},output_completed_stages:['登记完成']},user:{name:'老师'},query:'',resetSearch(){renderContext.query='';}};
renderContext.state.outputs.push({id:'dataset',title:'研究数据集',type:'数据集',stage:'准备中',tasks:[]});
context.window.MedAIOutputs.render(renderContext);
const page=dom.get('#page');
assert.match(page.innerHTML,/成果类型<select data-out-filter="type">/);
assert.match(page.innerHTML,/data-out-type="数据集" aria-pressed="false">数据集 <span>1<\/span>/);
page.onchange({target:{dataset:{outFilter:'stage'},value:'返修'}});
page.onchange({target:{dataset:{outFilter:'type'},value:'专利'}});
assert.match(page.innerHTML,/新建专利/);
assert.match(page.innerHTML,/value="专利" selected/);
assert.match(page.innerHTML,/data-out-type="专利" aria-pressed="true"/);
assert.doesNotMatch(page.innerHTML,/>返修<\/option>/);
assert.match(page.innerHTML,/专利一/);
assert.doesNotMatch(page.innerHTML,/data-out-detail="a"/);
page.onchange({target:{dataset:{outFilter:'type'},value:'数据集'}});
assert.match(page.innerHTML,/value="数据集" selected/);
assert.match(page.innerHTML,/data-out-type="数据集" aria-pressed="true"/);
assert.match(page.innerHTML,/研究数据集/);
console.log('OUTPUT_FILTERS_OK');
