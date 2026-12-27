// Run with: node tests/test_report_filters.cjs (no npm dependencies).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../app/app.js'), 'utf8');
const elements = new Map();
const element = selector => {
  if (!elements.has(selector)) elements.set(selector, {});
  return elements.get(selector);
};
const reports = [
  {id:'a',member:'林知夏',_member_group:'医学影像组',week:2,status:'待批阅',summary:'AUC 提升'},
  {id:'b',member:'林知夏',_member_group:'医学影像组',week:10,status:'已批阅',feedback_published_at:'2026-11-04',feedback_seen_at:null},
  {id:'c',member:'周牧野',week:10,status:'需修改',student_reply:'已补充实验',teacher_seen_reply:false},
  {id:'d',member:'周牧野',week:2,status:'已批阅',student_reply:'谢谢老师',teacher_seen_reply:true,feedback_published_at:'2026-11-03',feedback_seen_at:'2026-11-04'},
  {id:'e',member:'<script> & "',week:1,summary:'历史记录'},
];
const context = vm.createContext({
  window:{},state:{reports,members:[{name:'林知夏',group:'医学影像组'},{name:'周牧野',group:''}]}, user:{role:'teacher'}, filters:{}, query:'',
  $:element, document:{querySelectorAll:() => []},
  esc:value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])),
  reportCard:report => `<article>${report.id}</article>`,
  empty:text => text,
  download:(name,content) => { context.exported = JSON.parse(content); },
});
vm.runInContext(fs.readFileSync(path.join(__dirname,'../app/report-tasks.js'),'utf8'),context);
context.MedAIReportTasks=context.window.MedAIReportTasks;
vm.runInContext(source.slice(source.indexOf('function reportHasUnread('), source.indexOf('function reportCard(')), context);
const select = (selection = {}, role = 'teacher') => Array.from(context.filterReports(reports, selection, role), r => r.id);

assert.deepEqual(select(), ['b','c','a','d','e']); // Week 10 sorts before week 2.
assert.deepEqual(select({record_id:'a'}), ['a']); // A workbench link targets one report.
assert.deepEqual(Array.from(context.filterReports([{id:'last',report_year:2026,week:53},{id:'first',report_year:2027,week:1}],{},'teacher'),r=>r.id),['first','last']);
assert.deepEqual(Array.from(context.filterReports([
  {id:'previous',report_year:2026,week:4,week_start:'2026-11-23'},
  {id:'restarted',report_year:2026,week:1,week_start:'2026-11-30'},
],{},'teacher'),r=>r.id),['restarted','previous']);
assert.deepEqual(Array.from(context.filterReports([{id:'last',report_year:2026,week:1},{id:'first',report_year:2027,week:1}],{year:'2027'},'teacher'),r=>r.id),['first']);
assert.deepEqual(select({member:'林知夏',week:'10',status:'已批阅'}), ['b']);
assert.deepEqual(select({member:'林知夏',week:'10',status:'待批阅'}), []);
assert.deepEqual(select({group:'group:医学影像组',week:'10',status:'已批阅'}), ['b']);
assert.deepEqual(select({group:'ungrouped'}), ['c','d','e']);
assert.deepEqual(select({group:'group:不存在的小组'}), []);
assert.deepEqual(select({unread:true}), ['c']); // Unread replies for teachers.
assert.deepEqual(select({unread:true}, 'student'), ['b']); // Unread feedback for students.
assert.deepEqual(select({query:'  auc  '}), ['a']);
assert.deepEqual(select({sort:'oldest'}), ['e','a','d','b','c']);
assert.deepEqual(select({status:'待批阅'}), ['a','e']); // Older records may omit status.
assert.deepEqual(reports.map(r => r.id), ['a','b','c','d','e']);

context.filters = {member:'林知夏',week:'10',status:'已批阅'};
context.renderReports();
assert.match(element('#page').innerHTML, /显示 1 \/ 5 份周报/);
assert.match(element('#page').innerHTML, /value="林知夏" selected/);
assert.match(element('#page').innerHTML, /&lt;script&gt; &amp; &quot;/);
element('[data-export]').onclick();
assert.deepEqual(context.exported.map(r => r.id), ['b']);

context.filters = {member:'林知夏',week:'10',status:'待批阅'};
context.renderReports();
assert.match(element('#page').innerHTML, /没有符合条件的周报/);
assert.match(element('#page').innerHTML, /data-export disabled/);
context.user = {role:'student'};
context.filters = {};
context.renderReports();
assert.doesNotMatch(element('#page').innerHTML, /data-report-filter="member"/);
assert.doesNotMatch(element('#page').innerHTML, /data-report-filter="group"/);
console.log('REPORT_FILTERS_OK');
