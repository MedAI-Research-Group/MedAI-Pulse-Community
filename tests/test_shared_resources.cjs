const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const context=vm.createContext({window:{}});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/resources.js'),'utf8'),context);
const {selectItems,projectId}=context.window.MedAIResources;
const projects=[{id:'p1',name:'实验工具'},{id:'p2',name:'组会资料'}];
const items=[{id:'a',title:'工具说明',resource_project_id:'p1',category:'代码与工具',_favorited:true,updated_at:'2026-11-04',attachments:[{filename:'readme.md'}]},
 {id:'b',title:'组会汇报',resource_project_id:'p2',category:'课件与讲义',updated_at:'2026-11-03'},
 {id:'c',title:'原有文献',authors:'旧作者',year:2025,updated_at:'2026-11-02'},
 {id:'d',title:'项目已不存在的资源',resource_project_id:'missing',updated_at:'2026-11-01'}];
const ids=result=>Array.from(result,item=>item.id);
assert.deepEqual(ids(selectItems(items,projects,{project:'p1',category:'代码与工具',favorites:true})),['a']);
assert.deepEqual(ids(selectItems(items,projects,{project:'ungrouped'})),['c','d']);
assert.deepEqual(ids(selectItems(items,projects,{},'readme.md')),['a']);
assert.deepEqual(ids(selectItems(items,projects,{},'旧作者')),['c']);
assert.equal(projectId(items[3],projects),'');
assert.equal(items[3].resource_project_id,'missing');
assert.deepEqual(ids(selectItems([{...items[0],visibility:'subgroup',shared_group:'影像组'},items[1]],projects,{visibility:'group'})),['b']);
console.log('SHARED_RESOURCE_FILTERS_OK');
