const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const elements=new Map();
const document={querySelector(key){if(!elements.has(key))elements.set(key,{});return elements.get(key);}};
const context=vm.createContext({window:{},document});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/workbench.js'),'utf8'),context);
const ui=context.window.MedAIWorkbench;
const items=[
 {key:'mine',mine:true,category:'成果任务',title:'<script>需要转义</script>',context:'心电论文',assignee:'小林',group:'影像组',overdue:true,deadline:'2026-11-01',days_left:-3,notice:{id:'a',read:false},can_complete:true,can_postpone:true,history:[]},
 {key:'team',mine:false,category:'报销材料',title:'补发票',assignee:'小张',group:'算法组',deadline:'2026-11-07',days_left:3,notice:null,history:[]},
 {key:'official',mine:true,category:'会议投稿',title:'CVPR',deadline:'2026-11-05',days_left:1,notice:{id:'b',read:true},official:true,can_postpone:false,can_complete:false,history:[]},
 {key:'undated',mine:true,category:'周报修改',title:'补实验',deadline:'',days_left:null,notice:null,history:[]},
];
const select=(filters,query='')=>Array.from(ui.select(items,filters,query),i=>i.key);
assert.deepEqual(select({scope:'mine'}),['mine','official','undated']);
assert.deepEqual(select({scope:'team'}),['mine','team','official','undated']);
assert.deepEqual(select({scope:'mine',deadline:'overdue'}),['mine']);
assert.deepEqual(select({scope:'mine',deadline:'soon'}),['official']);
assert.deepEqual(select({scope:'mine',deadline:'undated'}),['undated']);
assert.deepEqual(select({scope:'mine',notice:true}),['mine']);
assert.deepEqual(select({scope:'mine',category:'会议投稿'}),['official']);
assert.deepEqual(select({scope:'mine'},'影像组'),['mine']);
ui.render({user:{id:2,group_id:1},data:{items,counts:{mine:3,overdue:1,soon:1,unread:1},can_team:false},query:''});
const html=elements.get('#page').innerHTML;
assert.match(html,/&lt;script&gt;需要转义&lt;\/script&gt;/);
assert.doesNotMatch(html,/<script>需要转义/);
assert.doesNotMatch(html,/data-wb-postpone="official"/);
assert.doesNotMatch(html,/data-wb-open="team"/);
assert.match(html,/data-wb-complete="mine"/);
console.log('WORKBENCH_FILTERS_AND_PERMISSIONS_OK');
