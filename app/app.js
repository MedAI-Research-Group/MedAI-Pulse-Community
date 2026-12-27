(function(){
'use strict';

const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>'"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
let workbenchData={items:[],counts:{}},workbenchError='',workbenchLoading=false;
let user=null,csrf='',state={},page='dashboard',query='',sortKey='',sortDir=1,filters={},editingId=null,editingType=null,toastTimer=null,plannerDate=new Date();

const configs={
 members:{title:'成员管理',studentTitle:'研究组成员',singular:'成员',icon:'◎',fields:[{key:'name',label:'姓名',type:'text',required:true},{key:'group',label:'所属小组（可自定义）',type:'member-group'},{key:'role',label:'身份',type:'select',options:['学生','博士生','硕士生','本科生','研究助理','教师','访问学者']},{key:'area',label:'研究方向',type:'text'},{key:'status',label:'在岗状态',type:'select',options:['在岗','讨论中','外出','请假','远程','离组']},{key:'email',label:'邮箱',type:'email'},{key:'joined',label:'加入日期',type:'date'}],columns:[['name','姓名'],['group','所属小组'],['role','身份'],['area','研究方向'],['status','状态'],['joined','加入日期']],filter:'status'},
 reports:{title:'周报与导师评语',studentTitle:'我的周报',singular:'周报',icon:'▤',fields:[{key:'member',label:'汇报人',type:'text',teacher:true},{key:'week',label:'周次',type:'number',required:true},{key:'summary',label:'本周进展',type:'textarea',full:true,required:true},{key:'blocker',label:'困难与风险',type:'textarea',full:true},{key:'next',label:'下周计划',type:'textarea',full:true},{key:'attachments',label:'图片 / PDF / Word 附件',type:'file',full:true},{key:'deadline',label:'修改截止日期',type:'date',teacher:true},{key:'comment',label:'导师评语',type:'textarea',full:true,teacher:true}],columns:[['member','汇报人'],['week','周次'],['summary','进展摘要'],['status','批阅状态']],filter:'status'},
 projects:{title:'项目与里程碑',studentTitle:'研究项目',singular:'项目',icon:'◇',fields:[{key:'name',label:'项目名称',type:'text',required:true},{key:'owner',label:'负责人',type:'text'},{key:'group',label:'内部小组',type:'text'},{key:'status',label:'项目状态',type:'select',required:true,options:['进行中','已完成','已暂停']},{key:'progress',label:'完成度（%）',type:'number'},{key:'risk',label:'风险等级',type:'select',options:['低','中','高']},{key:'deadline',label:'截止日期',type:'date'},{key:'milestone',label:'下一里程碑',type:'text',full:true},{key:'description',label:'项目说明',type:'textarea',full:true}],columns:[['name','项目'],['owner','负责人'],['group','小组'],['status','项目状态'],['progress','进度'],['risk','风险'],['deadline','截止日期']],filter:'status'},
 outputs:{title:'成果全过程管理',studentTitle:'成果全过程管理',singular:'成果',icon:'✦',fields:[{key:'title',label:'成果标题',type:'text',full:true,required:true},{key:'type',label:'成果类型',type:'select',options:['论文','专利','软件','数据集','报告','奖项']},{key:'authors',label:'作者/贡献者',type:'text',full:true},{key:'venue',label:'期刊/会议/平台',type:'text'},{key:'year',label:'年份',type:'number'},{key:'status',label:'状态',type:'select',options:['准备中','投稿中','已接收','已发表','已授权']},{key:'url',label:'链接/DOI',type:'url',full:true},{key:'attachments',label:'成果附件',type:'file',full:true}],columns:[['title','成果标题'],['type','类型'],['authors','作者'],['year','年份'],['status','状态'],['attachments','附件']],filter:'type'},
 events:{title:'日程与预约管理',studentTitle:'讨论预约',singular:'日程',icon:'□',fields:[{key:'title',label:'日程标题',type:'text',teacher:true},{key:'type',label:'类型',type:'select',options:['组会','项目讨论','一对一','开放预约','学术报告'],teacher:true},{key:'date',label:'日期',type:'date',required:true},{key:'time',label:'时间',type:'time',required:true},{key:'duration',label:'时长（分钟）',type:'number'},{key:'participants',label:'参与者',type:'text',full:true,teacher:true},{key:'location',label:'地点/会议链接',type:'text',full:true},{key:'note',label:'讨论主题/备注',type:'textarea',full:true},{key:'status',label:'状态',type:'select',options:['待确认','已确认','已完成','已取消'],teacher:true}],columns:[['title','日程'],['type','类型'],['date','日期'],['time','时间'],['participants','参与者'],['status','状态']],filter:'status'},
 announcements:{title:'课题组公告',studentTitle:'课题组公告',singular:'公告',icon:'◉',fields:[{key:'title',label:'公告标题',type:'text',required:true,full:true},{key:'level',label:'重要程度',type:'select',options:['普通','重要','紧急'],required:true},{key:'content',label:'公告内容',type:'textarea',required:true,full:true}],columns:[['title','公告'],['level','级别'],['author','发布人'],['published_at','发布时间']],filter:'level'},
 todos:{title:'我的计划与待办',studentTitle:'我的计划与待办',singular:'待办',icon:'✓',fields:[{key:'title',label:'待办事项',type:'text',required:true,full:true},{key:'date',label:'计划日期',type:'date',required:true},{key:'note',label:'备注',type:'textarea',full:true}],columns:[['title','事项'],['date','日期'],['completed','状态']],filter:'completed'},
 literature:{title:'组内共享资源',studentTitle:'组内共享资源',singular:'文献',icon:'▣',fields:[{key:'title',label:'文献标题',type:'text',required:true,full:true},{key:'authors',label:'作者',type:'text',full:true},{key:'year',label:'年份',type:'number'},{key:'category',label:'文献分类',type:'select',options:['综述','理论方法','实验研究','数据与工具','学位论文','其他']},{key:'tags',label:'关键词',type:'text',full:true},{key:'doi',label:'DOI / 在线链接',type:'url',full:true},{key:'summary',label:'推荐理由 / 摘要',type:'textarea',required:true,full:true},{key:'attachments',label:'文献 PDF / Word',type:'file',full:true}],columns:[['title','文献'],['authors','作者'],['year','年份'],['submitted_by','分享人']],filter:'year'}
};

async function api(path,options={}){
 const init={method:options.method||'GET',headers:{}};
 if(options.body!==undefined){init.body=JSON.stringify(options.body);init.headers['Content-Type']='application/json'}
 if(init.method!=='GET')init.headers['X-CSRF-Token']=csrf;
 let res;
 try{res=await fetch('/api'+path,init)}catch(error){
  const local=['127.0.0.1','localhost','[::1]'].includes(window.location.hostname);
  throw new Error(local?'无法连接本机服务。请双击“启动知行平台.cmd”，启动后刷新页面重试。':'无法连接平台服务，请检查网络后重试；如果仍无法连接，请联系平台管理员。');
 }
 let payload={};try{payload=await res.json()}catch(e){}
 if(res.status===401){showAuth();throw new Error(payload.error||'请重新登录')}
 if(!res.ok){const error=new Error(payload.error||'操作失败');error.status=res.status;throw error}return payload;
}
function toast(message){const t=$('#toast');t.textContent=message;t.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>t.classList.remove('show'),2400)}
async function loadPublicConfig(){try{const config=await api('/public-config');const email=String(config.admin_contact_email||'').trim();if(email){const box=$('#admin-contact'),link=$('#admin-contact-link');link.textContent=email;link.href='mailto:'+email;box.classList.remove('hidden')}}catch(e){}}
function showAuth(){window.MedAIReportTasks?.reset();window.MedAIWorkbench?.reset();workbenchData={items:[],counts:{}};workbenchError='';window.MedAIConferences?.reset();window.MedAIResources?.reset();window.MedAIFinance?.reset();user=null;$('#app-shell').classList.add('hidden');$('#auth-screen').classList.remove('hidden')}
function showApp(){
 $('#auth-screen').classList.add('hidden');$('#app-shell').classList.remove('hidden');updateUserBadge();
 $('#brand-name').textContent=state.research_group?.name||'我的课题组';
 $('#storage-count').textContent=state.research_group?.name||(user.role==='teacher'?'独立课题组':'学生工作台');renderNav();setPage('dashboard',false);
 if(user.force_password)toast('首次登录，请尽快修改默认密码');
 setTimeout(showUnreadAnnouncement,350);
}
function updateUserBadge(){const avatar=$('#user-avatar');avatar.textContent=user.name.slice(0,1);avatar.style.backgroundImage=user.avatar_url?`url("${String(user.avatar_url).replace(/["\\]/g,'')}")`:'';avatar.classList.toggle('has-photo',Boolean(user.avatar_url));avatar.title=`${user.name}${user.title?' · '+user.title:''}`;$('#user-menu-name').textContent=user.name;$('#user-menu-role').textContent=roleLabels(user).join(' · ')}
async function loadWorkbench(){const current=user?.id;if(!current)return;try{const result=await api('/workbench');if(user?.id===current){workbenchData=result;workbenchError='';}}catch(error){if(user?.id===current){workbenchData={items:[],counts:{}};workbenchError=error.message;}}updateReminderBadge();}
function updateReminderBadge(){const count=workbenchData.counts?.unread||0;$('#reminder-count').textContent=count?String(count):'';$('#reminder-button').title=count?`${count} 条未读截止提醒`:'查看我的待办与截止提醒';}
async function refresh(){state=await api('/state');user=state.user;await loadWorkbench();renderNav();render()}
function renderWorkbench(){MedAIWorkbench.render({data:workbenchData,error:workbenchError,user,query,api,refresh,toast,open:openWorkItem,addTodo:()=>openRecord('todos'),clearSearch:()=>{query='';$('#global-search').value=''}})}
function openWorkItem(item){
 const destination=item.source==='conference_watches'?'conferences':item.source==='todos'?'planner':item.source;
 setPage(destination,false);
 if(item.source==='reports')filters={record_id:item.record_id};
 render();
 if(item.source==='outputs')MedAIOutputs.openDetail(item.record_id,item.task_id?'info':'overview');
 else if(item.source==='reports'){const report=(state.reports||[]).find(r=>r.id===item.record_id);if(report&&(user.role==='teacher'||(report.revision_requested||report.status==='需修改')))openRecord('reports',item.record_id);}
 else if(item.source==='finance')MedAIFinance.focusRecord(item.record_id);
 else if(item.source==='projects'&&user.role==='teacher')openRecord('projects',item.record_id);
 else if(item.source==='events'){const button=document.querySelector(`[data-edit="${CSS.escape(item.record_id)}"]`);if(button)button.click();else{query=item.title.replace(/^(确认：|参加：)/,'');$('#global-search').value=query;render();}}
 else if(item.source==='todos')openRecord('todos',item.record_id);
}
$('#reminder-button').onclick=()=>setPage('workbench');
setInterval(async()=>{if(!user||document.hidden||workbenchLoading)return;workbenchLoading=true;try{if(page==='dashboard'&&!document.querySelector('dialog[open]'))await refresh();else{await loadWorkbench();renderNav();if(page==='workbench'&&!document.querySelector('dialog[open]'))render();}}catch(error){workbenchError=error.message;}finally{workbenchLoading=false}},60000);


$('#login-form').onsubmit=async e=>{e.preventDefault();$('#login-error').textContent='';const body=Object.fromEntries(new FormData(e.currentTarget));try{const result=await api('/login',{method:'POST',body});user=result.user;csrf=result.csrf;await refresh();showApp()}catch(err){$('#login-error').textContent=err.message}};
loadPublicConfig();
$('#student-register-open').onclick=()=>{$('#student-register-error').textContent='';$('#student-register-form').reset();$('#student-register-dialog').showModal()};
document.querySelectorAll('[data-student-register-close]').forEach(b=>b.onclick=()=>$('#student-register-dialog').close());
$('#student-register-form').onsubmit=async e=>{e.preventDefault();$('#student-register-error').textContent='';const body=Object.fromEntries(new FormData(e.currentTarget));try{const result=await api('/register/student',{method:'POST',body});$('#student-register-dialog').close();toast(result.message||'入组申请已提交')}catch(err){$('#student-register-error').textContent=err.message}};
$('#teacher-register-open').onclick=()=>{$('#teacher-register-error').textContent='';$('#teacher-register-form').reset();$('#teacher-register-dialog').showModal()};
document.querySelectorAll('[data-register-close]').forEach(b=>b.onclick=()=>$('#teacher-register-dialog').close());
$('#teacher-register-form').onsubmit=async e=>{e.preventDefault();$('#teacher-register-error').textContent='';const body=Object.fromEntries(new FormData(e.currentTarget));try{const result=await api('/register/teacher',{method:'POST',body});$('#teacher-register-dialog').close();toast(result.message||'申请已提交，请等待审核')}catch(err){$('#teacher-register-error').textContent=err.message}};
let usernameCheckTimer=null;document.querySelectorAll('#student-register-form [name="username"],#teacher-register-form [name="username"]').forEach(input=>input.addEventListener('input',()=>{const status=input.parentElement.querySelector('[data-username-status]');clearTimeout(usernameCheckTimer);status.textContent='';status.className='username-status';if(!input.validity.valid)return;usernameCheckTimer=setTimeout(async()=>{try{const result=await api('/username-available?username='+encodeURIComponent(input.value.trim()));status.textContent=result.message;status.classList.add(result.available?'available':'unavailable')}catch(err){status.textContent='暂时无法检测，请提交时重试'}},300)}));
$('#logout-button').onclick=async()=>{
 try{await api('/logout',{method:'POST',body:{}});csrf='';showAuth();toast('已安全退出')}
 catch(err){toast('退出失败：'+err.message)}
};
$('#change-password').onclick=()=>{$('#password-error').textContent='';$('#password-form').reset();$('#password-dialog').showModal()};
document.querySelectorAll('[data-password-close]').forEach(b=>b.onclick=()=>$('#password-dialog').close());
$('#password-form').onsubmit=async e=>{e.preventDefault();const body=Object.fromEntries(new FormData(e.currentTarget));try{await api('/change-password',{method:'POST',body});user.force_password=0;$('#password-dialog').close();toast('密码已更新')}catch(err){$('#password-error').textContent=err.message}};
$('#edit-profile').onclick=()=>{const form=$('#profile-form');$('#profile-error').textContent='';for(const key of ['name','title','institution','research_area','email','phone','bio','avatar_url'])form.elements[key].value=user[key]||'';$('#profile-dialog').showModal()};
document.querySelectorAll('[data-profile-close]').forEach(b=>b.onclick=()=>$('#profile-dialog').close());
$('#profile-form').onsubmit=async e=>{e.preventDefault();$('#profile-error').textContent='';const body=Object.fromEntries(new FormData(e.currentTarget));try{const result=await api('/profile',{method:'PUT',body});user=result.user;state.user=result.user;updateUserBadge();$('#profile-dialog').close();render();toast('个人资料已保存')}catch(err){$('#profile-error').textContent=err.message}};

function hasFinance(){return (user?.roles||[]).includes('finance')}
function roleLabels(account){return (account.roles||[account.role]).map(role=>({teacher:'教师',student:'学生',finance:'财务管理'})[role]||role)}
function navItems(){const items=user.role==='teacher'?
 [{id:'dashboard',label:'总览',icon:'⌂'},{id:'announcements',label:'公告',icon:'◉',count:(state.unread_announcements||[]).length},{id:'planner',label:'日历与待办',icon:'▦'},{id:'literature',label:'组内共享资源',icon:'▣'},{id:'projects',label:'项目',icon:'◇'},{id:'reports',label:'周报批阅',icon:'▤',count:(state.reports||[]).filter(x=>x.status==='待批阅'||(x.student_reply&&x.teacher_seen_reply===false)).length},{id:'members',label:'成员',icon:'◎'},{id:'outputs',label:'成果',icon:'✦'},{id:'events',label:'日程预约',icon:'□'},{id:'accounts',label:'账号管理',icon:'♙'},{id:'settings',label:'数据设置',icon:'⚙'}]:
 [{id:'dashboard',label:'我的首页',icon:'⌂'},{id:'announcements',label:'公告',icon:'◉',count:(state.unread_announcements||[]).length},{id:'planner',label:'日历与待办',icon:'▦'},{id:'literature',label:'组内共享资源',icon:'▣'},{id:'reports',label:'我的周报',icon:'▤',count:(state.reports||[]).filter(x=>x.feedback_published_at&&!x.feedback_seen_at).length},{id:'events',label:'讨论预约',icon:'□'},{id:'projects',label:'研究项目',icon:'◇'},{id:'outputs',label:'研究成果',icon:'✦'},{id:'members',label:'小组成员',icon:'◎'}];items.splice(1,0,{id:'workbench',label:'我的待办',icon:'✓',count:workbenchData.counts?.unread||0});items.splice(2,0,{id:'conferences',label:'会议倒计时',icon:'◷'});if(hasFinance())items.splice(items.findIndex(item=>item.id==='events'),0,{id:'finance',label:'财务管理',icon:'¥'});return items;}
const workspaceIcons={
 workbench:'<rect x="3" y="3" width="18" height="18" rx="3"/><path d="m7 12 3 3 7-7"/>',
 dashboard:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
 announcements:'<path d="m3 10 16-6v16L3 14zM7 16l1 5h4l-2-6M21 9v6"/>',
 planner:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18m-12 5 2 2 4-4"/>',
 literature:'<path d="M3 7a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM8 12h8m-8 4h5"/>',
 projects:'<rect x="3" y="6" width="18" height="15" rx="2"/><path d="M8 6V3h8v3M3 11h18m-11 0v3h4v-3"/>',
 reports:'<path d="M8 3H5a2 2 0 0 0-2 2v15a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2h-3"/><rect x="8" y="1" width="8" height="5" rx="1"/><path d="m7 12 2 2 3-3m2 2h3m-10 5h10"/>',
 members:'<circle cx="9" cy="8" r="4"/><path d="M2 21v-3a6 6 0 0 1 12 0v3m2-18a4 4 0 0 1 0 8m2 4a5 5 0 0 1 4 5v1"/>',
 outputs:'<path d="M6 3h9l4 4v14H6zM14 3v5h5M9 12h7m-7 4h7"/>',
 events:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18m-13 4h2m4 0h2m-8 3h2"/>',
 accounts:'<circle cx="10" cy="7" r="4"/><path d="M3 21v-3a7 7 0 0 1 11-5m3 1 4 2v3l-4 3-4-3v-3z"/>',
 settings:'<path d="M4 7h16M4 17h16"/><circle cx="8" cy="7" r="3" fill="var(--nav)"/><circle cx="16" cy="17" r="3" fill="var(--nav)"/>',
 conferences:'<circle cx="12" cy="13" r="8"/><path d="M12 9v5l3 2M9 2h6m-3 0v3m6 1 2-2"/>',
 finance:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 9h18m-6 5h6m-12-1v5m-2-4h4m-4 2h4"/>'
};
const pageDescriptions={workbench:'集中处理个人任务，跟进截止日期与延期安排。',dashboard:'课题组的研究进展、待办与协作动态。',announcements:'集中查看课题组通知，及时了解重要安排。',conferences:'关注目标会议，掌握投稿截止与会议日程。',planner:'把研究计划、讨论安排与个人待办放在一起。',literature:'按项目整理资料，与全课题组或自己的小组共享。',projects:'跟踪研究项目、负责人、里程碑与下一步计划。',reports:'记录每周进展，让导师反馈与后续行动形成闭环。',members:'按小组、研究方向与状态管理课题组成员。',outputs:'跟踪论文、专利与软著从立项到完成的每一步。',events:'安排组会与研究讨论，查看预约和确认状态。',finance:'管理课题组报销记录、付款进度与相关凭证。',accounts:'管理账号、入组申请与多重身份权限。',settings:'导出、备份和维护课题组数据。'};
function renderNav(){let section='';const navGroup=n=>['accounts','settings'].includes(n.id)?2:['outputs','projects','reports','members','literature','finance'].includes(n.id)?1:0;$('#nav').innerHTML=navItems().sort((a,b)=>navGroup(a)-navGroup(b)).map(n=>{const group=['工作空间','研究协作','管理设置'][navGroup(n)];const heading=group!==section?`<div class="nav-section-label">${group}</div>`:'';section=group;return `${heading}<button class="nav-button ${page===n.id?'active':''}" data-page="${n.id}" title="${n.label}" ${page===n.id?'aria-current="page"':''}><i aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${workspaceIcons[n.id]||workspaceIcons.dashboard}</svg></i><span>${n.label}</span>${n.count?`<em>${n.count}</em>`:''}</button>`}).join('');document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>setPage(b.dataset.page))}
function syncPageHeading(){const current=navItems().find(n=>n.id===page);$('#page-breadcrumb').textContent=current?.label||'总览';$('#page-description').textContent=pageDescriptions[page]||'';$('#app-shell').dataset.page=page;}
function setPage(id,doRender=true){page=id;query='';sortKey='';filters={};$('#global-search').value='';closeMobileNav();renderNav();syncPageHeading();if(doRender)render();window.scrollTo(0,0)}
function render(){syncPageHeading();$('#page').onclick=null;$('#page').onchange=null;if(!hasFinance())window.MedAIFinance?.reset();if(page==='finance'&&!hasFinance())return setPage('dashboard');const cfg=configs[page];$('#page-title').textContent=page==='dashboard'?(user.role==='teacher'?'研究工作总览':'我的研究工作台'):page==='workbench'?'我的待办':page==='conferences'?'会议倒计时':page==='finance'?'财务管理':page==='accounts'?'账号与权限管理':page==='settings'?'数据与备份设置':page==='planner'?'日历与计划中心':cfg?(user.role==='teacher'?cfg.title:cfg.studentTitle):'';if(page==='dashboard')renderDashboard();else if(page==='workbench')renderWorkbench();else if(page==='conferences')MedAIConferences.render({state,user,query,api,refresh,toast,isActive:()=>page==='conferences'});else if(page==='finance')MedAIFinance.render({user,query,api,refresh,toast,isActive:()=>page==='finance'&&hasFinance()});else if(page==='accounts')renderAccounts();else if(page==='settings')renderSettings();else if(page==='reports')renderReports();else if(page==='announcements')renderAnnouncements();else if(page==='planner')renderPlanner();else if(page==='literature')renderLiterature();else if(page==='outputs')MedAIOutputs.render({state,user,query,api,refresh,toast,download,attachmentLinks,collectAttachments,resetSearch:()=>{query='';$('#global-search').value=''}});else renderCollection(page)}

function renderDashboard(){user.role==='teacher'?renderTeacherDashboard():renderStudentDashboard()}
function renderTeacherDashboard(){
 const reports=state.reports||[],projects=state.projects||[],members=state.members||[],events=state.events||[],outputs=state.outputs||[];
 const unreadReplies=reports.filter(x=>x.student_reply&&x.teacher_seen_reply===false).length;
 const reviewed=reports.filter(x=>x.status==='已批阅'),stats=state.dashboard_stats||{},projectCounts=stats.projects||{};
 $('#page').innerHTML=`${MedAIWorkbench.summary(workbenchData,workbenchError)}<div class="notice"><b>导师待办</b><span>${reports.filter(x=>x.status==='待批阅').length} 份周报待批阅，${unreadReplies} 条学生新回复，${events.filter(x=>x.type==='预约申请'&&x.status==='待确认').length} 个预约申请待确认。</span><button class="link-button" data-go="reports">立即处理 →</button></div>
 <div class="stats"><article class="stat"><span>成员总数</span><strong>${members.length}</strong><small>${members.filter(x=>x.status==='在岗').length} 人在岗</small></article><article class="stat"><span>待批阅周报</span><strong>${reports.filter(x=>x.status==='待批阅').length}</strong><small class="warn">已批阅 ${reviewed.length} / ${reports.length} 份</small></article><article class="stat"><span>进行中项目</span><strong>${projectCounts['进行中']||0}</strong><small>已完成 ${projectCounts['已完成']||0} · 已暂停 ${projectCounts['已暂停']||0}</small></article><article class="stat"><span>研究成果</span><strong>${outputs.length}</strong><small>${stats.outputs_this_year||0} 项 ${stats.year||new Date().getFullYear()} 年度成果</small></article></div>
 <div class="dashboard-grid">${weeklyChart()}
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">APPOINTMENTS</small><h2>预约与近期日程</h2></div><button class="link-button" data-go="events">全部</button></div>${upcomingEvents(events).slice(0,5).map(eventRow).join('')||empty('暂无近期日程')}</section>
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">PROJECT RADAR</small><h2>项目风险雷达</h2></div><button class="link-button" data-go="projects">管理</button></div>${projects.filter(p=>p.status==='进行中').sort((a,b)=>b.progress-a.progress).slice(0,5).map(progressRow).join('')}</section>
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">LATEST REPORTS</small><h2>最新周报</h2></div><button class="link-button" data-go="reports">批阅</button></div>${reports.slice(0,5).map(r=>`<div class="activity"><i></i><div><b>${esc(r.member)} · 第${esc(r.week)}周</b><small>${esc(String(r.summary||(r.task_progress||[]).map(t=>t.title+' '+t.progress+'%').join('；')).slice(0,60))}</small></div><span class="badge ${r.status==='待批阅'?'orange':''}" data-status="${esc(r.status)}">${esc(r.status)}</span></div>`).join('')}</section></div>${dashboardBreakdowns()}`;bindGo();
}
function renderStudentDashboard(){
 const reports=state.reports||[],events=state.events||[],projects=state.projects||[];const latest=reports[0],unread=reports.filter(x=>x.feedback_published_at&&!x.feedback_seen_at);
 $('#page').innerHTML=`${MedAIWorkbench.summary(workbenchData,workbenchError)}${unread.length?`<div class="notice feedback-alert"><b>${unread.length} 条新评语</b><span>老师已反馈你的第 ${esc(unread[0].week)} 周周报，请及时查看并回复。</span><button class="button primary" data-go="reports">查看评语 →</button></div>`:''}<div class="notice student-welcome"><div><b>学生工作台</b><span>你好，${esc(user.name)}。本周的研究记录和讨论安排都在这里。</span></div><div class="quick-actions"><button class="button primary" data-new-report>填写本周周报</button><button class="button" data-new-event>预约老师</button></div></div>
 <div class="stats"><article class="stat"><span>已提交周报</span><strong>${reports.length}</strong><small>${reports.filter(x=>x.status==='已批阅').length} 份已获评语</small></article><article class="stat"><span>待修改</span><strong>${reports.filter(x=>x.revision_requested||x.status==='需修改').length}</strong><small class="warn">请及时处理导师意见</small></article><article class="stat"><span>讨论预约</span><strong>${events.filter(x=>x.type==='预约申请').length}</strong><small>${events.filter(x=>x.status==='已确认').length} 个已确认</small></article><article class="stat"><span>研究项目</span><strong>${state.dashboard_stats?.projects?.['进行中']||0}</strong><small>进行中 · 已完成 ${state.dashboard_stats?.projects?.['已完成']||0} · 已暂停 ${state.dashboard_stats?.projects?.['已暂停']||0}</small></article></div>
 <div class="dashboard-grid">${weeklyChart()}<section class="panel"><div class="panel-header"><div><small class="eyebrow">LATEST FEEDBACK</small><h2>最近导师反馈</h2></div><button class="link-button" data-go="reports">查看周报</button></div>${latest?`<div class="progress-row"><div><b>第 ${esc(latest.week)} 周 · ${esc(latest.status)}</b><small>${esc(latest.comment||'导师尚未填写评语')}</small></div></div><p class="subtext" style="margin-top:14px">${esc(latest.summary||(latest.task_progress||[]).map(t=>t.title+' '+t.progress+'%').join('；'))}</p>`:empty('还没有周报，立即提交第一份周报。')}</section>
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">MY SCHEDULE</small><h2>我的讨论安排</h2></div><button class="link-button" data-go="events">管理预约</button></div>${upcomingEvents(events).slice(0,5).map(eventRow).join('')||empty('暂无近期日程')}</section>
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">PROJECTS</small><h2>全组项目进展</h2></div><button class="link-button" data-go="projects">查看全部</button></div>${projects.slice(0,5).map(progressRow).join('')}</section>
 <section class="panel"><div class="panel-header"><div><small class="eyebrow">WEEKLY CHECKLIST</small><h2>本周建议</h2></div><div></div></div><div class="activity-list"><div class="activity"><i></i><div><b>记录可复现的实验结果</b><small>包含数据版本、参数与指标</small></div></div><div class="activity"><i></i><div><b>主动暴露困难与风险</b><small>让导师更早提供支持</small></div></div><div class="activity"><i></i><div><b>提前预约深度讨论</b><small>附上希望解决的具体问题</small></div></div></div></section></div>${dashboardBreakdowns()}`;
 $('[data-new-report]').onclick=()=>openRecord('reports');$('[data-new-event]').onclick=()=>openRecord('events');bindGo();
}
function weeklyChart(){
 const stats=state.dashboard_stats||{},weeks=stats.weeks||[],reports=state.reports||[],max=Math.max(1,...weeks.map(w=>w.count)),rate=Math.round(reports.filter(r=>r.status==='已批阅').length/Math.max(1,reports.length)*100);
 return `<section class="panel chart-panel"><div class="panel-header"><h2>周报提交节奏</h2><small class="subtext">最近 8 个自然周</small></div><div class="chart-wrap"><div class="bars">${weeks.map(w=>`<div class="bar-item" title="${esc(w.title)} · ${esc(w.start)} 至 ${esc(w.end)}：${w.count} 份"><div class="bar" style="height:${w.count/max*100}%;min-height:${w.count?4:0}px"></div><small>${esc(w.label)}<br>${w.count} 份</small></div>`).join('')}</div><div class="donut-area"><div class="donut" style="--value:${rate}"><div class="donut-label"><strong>${rate}%</strong><small>全部周报批阅率</small></div></div></div></div><p class="wb-week-note">按真实首次提交时间统计，周一至周日，北京时间。${stats.undated_reports?`另有 ${stats.undated_reports} 份历史周报缺少日期，未计入图表。`:''}</p></section>`;
}
function dashboardBreakdowns(){const stats=state.dashboard_stats||{};return `<div class="dashboard-breakdowns">${[['成果类型分布',stats.output_types],['成果阶段分布',stats.output_stages],['小组成果分布',stats.output_groups]].map(([title,counts])=>`<section class="panel"><h2>${title}</h2>${Object.entries(counts||{}).sort((a,b)=>b[1]-a[1]).map(([name,count])=>`<div class="dashboard-breakdown-row"><span>${esc(name==='未设置'?'未分组':name)}</span><strong>${count}</strong></div>`).join('')||'<p class="subtext">暂无成果</p>'}</section>`).join('')}</div>`}
function bindGo(){document.querySelectorAll('[data-go]').forEach(b=>b.onclick=()=>setPage(b.dataset.go))}
function upcomingEvents(events){return events.filter(e=>!['已完成','已取消'].includes(e.status)&&((e.type==='预约申请'&&e.status==='待确认')||Date.parse(`${e.date}T${e.time||'23:59'}+08:00`)>=Date.now())).sort((a,b)=>String(a.date||'').localeCompare(String(b.date||'')))}
function eventRow(e){return `<div class="activity"><i></i><div><b>${esc(e.title)}</b><small>${esc(e.date)} ${esc(e.time)} · ${esc(e.location||'待定')}</small></div><span class="badge ${e.status==='待确认'?'orange':''}" data-status="${esc(e.status)}">${esc(e.status)}</span></div>`}
function progressRow(p){return `<div class="progress-row"><div><b>${esc(p.name)}</b><small>${esc(p.status||'进行中')} · ${esc(p.owner)} · ${esc(p.milestone||'暂无里程碑')}</small><div class="progress-track"><div class="progress-fill" style="width:${Math.min(100,Number(p.progress)||0)}%"></div></div></div><strong class="score">${Number(p.progress)||0}%</strong></div>`}
function empty(text='暂无记录'){return `<div class="empty"><strong>${text}</strong></div>`}

function reportHasUnread(report,role){
 return role==='teacher'?Boolean(report.student_reply&&report.teacher_seen_reply===false):Boolean(report.feedback_published_at&&!report.feedback_seen_at);
}
function memberGroupNames(){
 if(Array.isArray(state.member_group_options))return state.member_group_options;
 return [...new Set((state.members||[]).map(member=>String(member.group||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
}
function matchesMemberGroup(group,selection){
 return !selection||selection===(group?'group:'+group:'ungrouped');
}
function memberGroupOptions(selected){
 return `<option value="">全部小组</option><option value="ungrouped" ${selected==='ungrouped'?'selected':''}>未分组</option>${memberGroupNames().map(group=>`<option value="${esc('group:'+group)}" ${selected==='group:'+group?'selected':''}>${esc(group)}</option>`).join('')}`;
}
function reportYear(r){return String(r.report_year||r.created_at?.slice(0,4)||'')}
function compareReportPeriods(a,b){
 return Number(reportYear(a)||0)-Number(reportYear(b)||0)
  ||String(a.week_start||'').localeCompare(String(b.week_start||''))
  ||(Number(a.week)||0)-(Number(b.week)||0);
}
function filterReports(reports,selection,role){
 const search=String(selection.query||'').trim().toLowerCase();
 const result=reports.filter(r=>(!selection.record_id||r.id===selection.record_id)&&(!selection.member||String(r.member||'')===selection.member)
  &&(!selection.week||String(r.week??'')===selection.week)
  &&(!selection.year||reportYear(r)===selection.year)
  &&matchesMemberGroup(r._member_group||'',selection.group)
  &&(!selection.status||(selection.status==='需修改'?Boolean(r.revision_requested||r.status==='需修改'):(r.status||'待批阅')===selection.status))
  &&(!selection.unread||reportHasUnread(r,role))
  &&(!search||Object.values(r).some(v=>String(v??'').toLowerCase().includes(search))));
 return result.sort((a,b)=>selection.sort==='member'
  ?String(a.member||'').localeCompare(String(b.member||''),'zh-CN')||compareReportPeriods(b,a)
  :(selection.sort==='oldest'?1:-1)*compareReportPeriods(a,b));
}
function renderReports(){
 const allReports=state.reports||[],selection={...filters,query};
 const reports=filterReports(allReports,selection,user.role);
 const scope=filterReports(allReports,{...selection,status:'',unread:false},user.role);
 const groupReports=allReports.filter(r=>matchesMemberGroup(r._member_group||'',filters.group));
 const members=[...new Set(groupReports.map(r=>String(r.member||'')).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const weeks=[...new Set(allReports.map(r=>String(r.week??'')).filter(Boolean))].sort((a,b)=>Number(b)-Number(a));
 const years=[...new Set(allReports.map(reportYear).filter(Boolean))].sort().reverse();
 const statuses=['','待批阅','已批阅','需修改'];
 const unread=scope.filter(r=>reportHasUnread(r,user.role)).length;
 const active=Boolean(filters.group||filters.member||filters.week||filters.year||filters.status||filters.unread||query||filters.sort||filters.record_id);
 const conditions=[filters.record_id?'从待办定位的周报':'',filters.group?(filters.group==='ungrouped'?'未分组':filters.group.slice(6)):'',filters.member,filters.year?filters.year+' 年':'',filters.week?`第 ${filters.week} 周`:'',filters.status,filters.unread?'仅未读消息':'',query?`关键词：${query}`:''].filter(Boolean);
 const options=(values,selected,label,format=v=>v)=>`<option value="">${label}</option>${values.map(v=>`<option value="${esc(v)}" ${selected===v?'selected':''}>${esc(format(v))}</option>`).join('')}`;
 $('#page').innerHTML=`<div class="page-toolbar"><div class="toolbar-group"><button class="button primary" data-add>＋ ${user.role==='teacher'?'新增周报':'填写本周周报'}</button><button class="button" data-export ${reports.length?'':'disabled'}>⇩ 导出筛选结果</button></div></div>
 <section class="report-filters" aria-label="周报筛选">
  <div class="report-filter-heading"><div><h2>周报筛选</h2><p>按小组、成员和周次查看批阅进度。</p></div><button class="button ghost" data-reset-reports ${active?'':'disabled'}>清空筛选</button></div>
  <div class="report-filter-fields">
   ${user.role==='teacher'?`<label>所属小组<select class="filter" data-report-filter="group">${memberGroupOptions(filters.group)}</select></label>`:''}
   ${user.role==='teacher'?`<label>汇报成员<select class="filter" data-report-filter="member">${options(members,filters.member,'全部成员')}</select></label>`:''}
   <label>年份<select class="filter" data-report-filter="year">${options(years,filters.year,'全部年份')}</select></label>
   <label>周次<select class="filter" data-report-filter="week">${options(weeks,filters.week,'全部周次',v=>`第 ${v} 周`)}</select></label>
   <label>排序<select class="filter" data-report-filter="sort">${[['','周次从新到旧'],['oldest','周次从旧到新'],['member','按成员排列']].filter(([value])=>user.role==='teacher'||value!=='member').map(([value,label])=>`<option value="${value}" ${(filters.sort||'')===value?'selected':''}>${label}</option>`).join('')}</select></label>
  </div>
  <div class="report-status-bar"><div class="report-status-options" role="group" aria-label="批阅状态">${statuses.map(status=>`<button class="report-status ${(filters.status||'')===status?'active':''}" data-report-status="${status}" ${status?`data-status="${status}"`:''} aria-pressed="${(filters.status||'')===status}">${status||'全部周报'}<span>${status?scope.filter(r=>status==='需修改'?Boolean(r.revision_requested||r.status==='需修改'):(r.status||'待批阅')===status).length:scope.length}</span></button>`).join('')}</div><button class="report-unread ${filters.unread?'active':''}" data-report-unread aria-pressed="${Boolean(filters.unread)}">仅看未读消息 <span>${unread}</span></button></div>
 </section>
 ${MedAIReportTasks.scheduleNotice(state.report_schedule)}
 <div class="report-results" role="status" aria-live="polite"><div><strong>显示 ${reports.length} / ${allReports.length} 份周报</strong>${conditions.length?`<span>${esc(conditions.join(' · '))}</span>`:`<span>当前显示${user.role==='teacher'?'全部成员、':''}全部周次的周报</span>`}</div></div>
 <div class="report-feed">${reports.map(reportCard).join('')||(allReports.length?`<div class="panel report-empty"><strong>没有符合条件的周报</strong><p>试试更换成员、周次或批阅状态，也可以清空筛选。</p><button class="button" data-reset-reports>清空筛选</button></div>`:empty('还没有周报记录'))}</div>`;
 $('[data-add]').onclick=()=>openRecord('reports');$('[data-export]').onclick=()=>download('reports.json',JSON.stringify(reports,null,2));
 document.querySelectorAll('[data-report-filter]').forEach(input=>input.onchange=e=>{const key=e.target.dataset.reportFilter;filters[key]=e.target.value;if(key==='group')filters.member='';renderReports()});
 document.querySelectorAll('[data-report-status]').forEach(button=>button.onclick=()=>{filters.status=button.dataset.reportStatus;renderReports()});
 $('[data-report-unread]').onclick=()=>{filters.unread=!filters.unread;renderReports()};
 document.querySelectorAll('[data-reset-reports]').forEach(button=>button.onclick=()=>{filters={};query='';$('#global-search').value='';renderReports()});
 document.querySelectorAll('[data-resubmit-report]').forEach(b=>b.onclick=()=>feedbackAction(b.dataset.resubmitReport,'resubmit',{}));
 document.querySelectorAll('[data-edit-report]').forEach(b=>b.onclick=()=>openRecord('reports',b.dataset.editReport));
 document.querySelectorAll('[data-delete-report]').forEach(b=>b.onclick=()=>removeRecord('reports',b.dataset.deleteReport));
 document.querySelectorAll('[data-feedback-read]').forEach(b=>b.onclick=()=>feedbackAction(b.dataset.feedbackRead,'feedback-read',{}));
 document.querySelectorAll('[data-reply-read]').forEach(b=>b.onclick=()=>feedbackAction(b.dataset.replyRead,'reply-read',{}));
 document.querySelectorAll('[data-send-reply]').forEach(b=>b.onclick=()=>{const id=b.dataset.sendReply,input=document.querySelector(`[data-reply-input="${CSS.escape(id)}"]`);feedbackAction(id,'reply',{reply:input.value})});
}
function reportCard(r){
 const newFeedback=user.role==='student'&&r.feedback_published_at&&!r.feedback_seen_at;
 const newReply=user.role==='teacher'&&r.student_reply&&r.teacher_seen_reply===false;
 const studentEditable=user.role==='student'&&r._can_edit===true;
 return `<article class="report-card ${newFeedback||newReply?'unread':''}">
  <header><div><span class="badge ${['待批阅','需修改'].includes(r.status)?'orange':''}" data-status="${esc(r.status||'待批阅')}">${esc(r.status||'待批阅')}</span>${r.revision_requested?'<span class="badge orange" data-status="需修改">需修改</span>':''} <span class="badge purple">${esc(r._member_group||'未分组')}</span>${newFeedback||newReply?'<span class="new-dot">新消息</span>':''}<h2>${esc(r.member)} · ${r.report_year?esc(r.report_year)+' 年 ':''}第 ${esc(r.week)} 周${r.week_start?' · '+esc(r.week_start):''}</h2></div></header>
  ${MedAIReportTasks.snapshot(r)}<div class="report-body"><section><small>${r.task_progress?.length?'本周补充进展':'本周进展'}</small><p>${esc(r.summary||(r.task_progress?.length?'进展详见上方任务完成情况':'未填写'))}</p></section><section><small>困难与风险</small><p>${esc(r.blocker||'无')}</p></section><section><small>下周计划</small>${MedAIReportTasks.nextSnapshot(r)}</section></div>
  ${Array.isArray(r.attachments)&&r.attachments.length?`<div class="report-attachments"><small>汇报附件</small>${attachmentLinks(r.attachments)}</div>`:''}
  <div class="feedback-thread"><div class="thread-item teacher-message"><b>导师评语</b><p>${esc(r.comment||'导师尚未填写评语')}</p>${newFeedback?`<button class="link-button" data-feedback-read="${esc(r.id)}">标记已读</button>`:''}</div>
  ${r.student_reply?`<div class="thread-item student-message"><b>学生回复</b><p>${esc(r.student_reply)}</p>${newReply?`<button class="link-button" data-reply-read="${esc(r.id)}">已阅回复</button>`:''}</div>`:''}
  ${user.role==='student'&&r.comment?`<div class="reply-composer"><textarea data-reply-input="${esc(r.id)}" maxlength="2000" placeholder="回复老师，例如：已补充置信区间，将在周五前更新实验结果。">${esc(r.student_reply||'')}</textarea><button class="button primary" data-send-reply="${esc(r.id)}">${r.student_reply?'更新回复':'回复老师'}</button></div>`:''}</div>
  ${MedAIReportTasks.feedbackHistory(r)}<footer><span class="subtext">${r.submitted_at||r.created_at?'提交时间：'+formatDateTime(r.submitted_at||r.created_at)+' · ':''}${r.deadline?'修改截止：'+esc(r.deadline)+' · ':''}${r.feedback_published_at?'批阅时间：'+formatDateTime(r.feedback_published_at):'尚未批阅'}${r.student_replied_at?' · 学生已回复':''}</span><div class="row-actions">${studentEditable&&(r.revision_requested||r.status==='需修改')?`<button data-resubmit-report="${esc(r.id)}">提交修改</button>`:''}${user.role==='teacher'||studentEditable?`<button data-edit-report="${esc(r.id)}">${user.role==='teacher'?'批阅':'编辑'}</button><button data-delete-report="${esc(r.id)}">删除</button>`:'<span class="subtext">周报已归档</span>'}</div></footer>
 </article>`;
}
async function feedbackAction(id,action,body){try{await api(`/reports/${id}/${action}`,{method:'POST',body});await refresh();toast(action==='resubmit'?'修改已提交，等待导师批阅':action==='reply'?'回复已发送':'已标记为已读')}catch(err){toast(err.message)}}

function renderLiterature(){MedAIResources.render({state,user,query,api,refresh,toast,download,attachmentLinks,collectAttachments});}

function renderCollection(type){
 const cfg=configs[type];let rows=(state[type]||[]).filter(r=>Object.values(r).some(v=>String(v??'').toLowerCase().includes(query.toLowerCase())));if(filters.value)rows=rows.filter(r=>String(r[cfg.filter])===filters.value);if(type==='members'&&filters.group)rows=rows.filter(r=>matchesMemberGroup(String(r.group||'').trim(),filters.group));if(sortKey)rows.sort((a,b)=>String(a[sortKey]??'').localeCompare(String(b[sortKey]??''),'zh-CN',{numeric:true})*sortDir);
 const canAdd=user.role==='teacher'||['reports','events','outputs','literature'].includes(type);const canManage=user.role==='teacher';const filterValues=[...new Set((state[type]||[]).map(r=>String(r[cfg.filter]??'')).filter(Boolean))];
 $('#page').innerHTML=`<div class="page-toolbar"><div class="toolbar-group">${canAdd?`<button class="button primary" data-add>＋ ${type==='events'&&user.role==='student'?'申请预约':'新增'+cfg.singular}</button>`:''}${canManage?'<button class="button" data-import>⇧ 导入</button>':''}<button class="button" data-export>⇩ 导出</button>${canManage&&type==='members'?'<button class="button" data-group-selected disabled>设置分组</button>':''}${canManage?'<button class="button danger" data-bulk disabled>删除所选</button>':''}</div><div class="toolbar-group">${type==='members'?`<select class="filter" aria-label="所属小组" data-member-group>${memberGroupOptions(filters.group)}</select>`:''}<select class="filter" data-filter><option value="">全部${fieldLabel(cfg,cfg.filter)}</option>${filterValues.map(v=>`<option ${filters.value===v?'selected':''}>${esc(v)}</option>`).join('')}</select><button class="button ghost" data-clear>清除筛选</button></div></div>
 ${type==='members'&&canManage?`<p class="member-group-hint">自定义小组：勾选成员后点击“设置分组”，可输入新组名或选择已有小组；留空即移出小组。当前共 ${memberGroupNames().length} 个小组。</p>`:''}
 <section class="panel table-panel"><div class="table-scroll"><table class="data-table"><thead><tr>${canManage?'<th><input type="checkbox" data-all></th>':''}${cfg.columns.map(c=>`<th class="sortable" data-sort="${c[0]}">${c[1]}${sortKey===c[0]?(sortDir===1?' ↑':' ↓'):''}</th>`).join('')}<th>操作</th></tr></thead><tbody>${rows.map(r=>recordRow(type,cfg,r,canManage)).join('')}</tbody></table>${rows.length?'':empty('没有符合条件的记录')}</div><div class="pagination"><span>共 ${rows.length} 条记录</span><span>${user.role==='student'?'仅显示与你相关的数据':'老师拥有完整管理权限'}</span></div></section>`;
 if(type==='members')$('[data-member-group]').onchange=e=>{filters.group=e.target.value;renderCollection(type)};if(canAdd)$('[data-add]').onclick=()=>openRecord(type);if(canManage){$('[data-import]').onclick=openImport;bindBulk(type)}$('[data-export]').onclick=()=>download(`${type}.json`,JSON.stringify(state[type]||[],null,2));$('[data-filter]').onchange=e=>{filters.value=e.target.value;renderCollection(type)};$('[data-clear]').onclick=()=>{filters={};renderCollection(type)};document.querySelectorAll('[data-sort]').forEach(th=>th.onclick=()=>{if(sortKey===th.dataset.sort)sortDir*=-1;else{sortKey=th.dataset.sort;sortDir=1}renderCollection(type)});document.querySelectorAll('[data-edit]').forEach(b=>b.onclick=()=>openRecord(type,b.dataset.edit));document.querySelectorAll('[data-delete]').forEach(b=>b.onclick=()=>removeRecord(type,b.dataset.delete));
}
function recordRow(type,cfg,r,canManage){const studentEditable=user.role==='student'&&((type==='reports'&&r.status!=='已批阅')||(type==='events'&&!['已完成','已取消'].includes(r.status))||(['outputs','literature'].includes(type)&&r._can_edit));return `<tr>${canManage?`<td><input type="checkbox" data-select="${esc(r.id)}"></td>`:''}${cfg.columns.map(c=>`<td>${cell(type,c[0],r[c[0]],r)}</td>`).join('')}<td><div class="row-actions">${canManage||studentEditable?`<button data-edit="${esc(r.id)}">编辑</button><button data-delete="${esc(r.id)}">删除</button>`:'<span class="subtext">只读</span>'}</div></td></tr>`}
function cell(type,key,v,r){if(type==='members'&&key==='group')return `<span class="badge ${v?'purple':''}">${esc(v||'未分组')}</span>`;if(['name','title','member'].includes(key))return `<span class="row-title">${esc(v)}</span>`;if(key==='attachments')return Array.isArray(v)&&v.length?`<span class="badge purple">${v.length} 个附件</span>`:'<span class="subtext">无</span>';if(key==='summary')return esc(String(v||'').slice(0,45))+(String(v||'').length>45?'…':'');if(key==='progress')return `<div style="min-width:95px">${Number(v)||0}%<div class="progress-track"><div class="progress-fill" style="width:${Number(v)||0}%"></div></div></div>`;if(['status','risk','type'].includes(key))return `<span class="badge ${['高','待批阅','需修改','待确认'].includes(String(v))?'orange':''}" ${['status','risk'].includes(key)?`data-status="${esc(v)}"`:''}>${esc(v)}</span>`;if(key==='week')return `第 ${esc(v)} 周`;return esc(v)}
function fieldLabel(cfg,key){return (cfg.fields.find(f=>f.key===key)||{label:key}).label}
function bindBulk(type){
 const bulk=$('[data-bulk]'),all=$('[data-all]'),groupButton=$('[data-group-selected]');
 const selectedIds=()=>[...document.querySelectorAll('[data-select]:checked')].map(input=>input.dataset.select);
 const update=()=>{const count=selectedIds().length;bulk.disabled=!count;bulk.textContent=count?`删除所选 (${count})`:'删除所选';if(groupButton){groupButton.disabled=!count;groupButton.textContent=count?`设置分组 (${count})`:'设置分组'}};
 all.onchange=()=>{document.querySelectorAll('[data-select]').forEach(input=>input.checked=all.checked);update()};
 document.querySelectorAll('[data-select]').forEach(input=>input.onchange=update);
 if(groupButton)groupButton.onclick=()=>openMemberGroupDialog(selectedIds());
 bulk.onclick=async()=>{const ids=selectedIds();if(confirm(`确定删除 ${ids.length} 条记录吗？`)){for(const id of ids)await api(`/records/${type}/${id}`,{method:'DELETE'});await refresh();toast('批量删除完成')}};
}
let memberGroupIds=[];
function openMemberGroupDialog(ids){
 memberGroupIds=ids;
 $('#member-group-count').textContent=`为已选的 ${ids.length} 位成员设置所属小组。使用相同组名的成员会归入同一小组。`;
 const currentGroups=[...new Set((state.members||[]).filter(member=>ids.includes(member.id)).map(member=>String(member.group||'').trim()))];
 $('#member-group-name').value=currentGroups.length===1?currentGroups[0]:'';
 $('#member-group-options').innerHTML=memberGroupNames().map(group=>`<option value="${esc(group)}"></option>`).join('');
 $('#member-group-error').textContent='';
 $('#member-group-dialog').showModal();
}
document.querySelectorAll('[data-member-group-close]').forEach(button=>button.onclick=()=>$('#member-group-dialog').close());
$('#member-group-form').onsubmit=async event=>{
 event.preventDefault();
 const button=$('#member-group-save'),group=$('#member-group-name').value.trim();
 button.disabled=true;$('#member-group-error').textContent='';
 try{for(const id of memberGroupIds)await api('/records/members/'+id,{method:'PUT',body:{group}});$('#member-group-dialog').close();await refresh();toast(group?`已将 ${memberGroupIds.length} 位成员分配到“${group}”`:'已将所选成员移出小组')}
 catch(error){$('#member-group-error').textContent=error.message}
 finally{button.disabled=false}
};

function renderAnnouncements(){const items=[...(state.announcements||[])].sort((a,b)=>String(b.published_at).localeCompare(String(a.published_at))),unread=new Set((state.unread_announcements||[]).map(x=>x.id));$('#page').innerHTML=`<div class="page-toolbar"><div class="toolbar-group">${user.role==='teacher'?'<button class="button primary" data-announcement-add>＋ 发布公告</button>':''}</div><span class="attention-count">${unread.size?`${unread.size} 条未读`:'全部已读'}</span></div><div class="announcement-list">${items.map(a=>`<article class="panel announcement-card ${unread.has(a.id)?'announcement-unread':''}"><div class="panel-header"><div><span class="badge ${a.level==='紧急'?'orange':''}">${esc(a.level||'普通')}</span><h2>${esc(a.title)}</h2></div><small>${esc(a.author)} · ${formatDateTime(a.published_at)}</small></div><p>${esc(a.content).replace(/\n/g,'<br>')}</p><footer>${unread.has(a.id)?`<button class="button" data-announcement-read="${esc(a.id)}">标记已读</button>`:''}${user.role==='teacher'?`<button class="button danger" data-announcement-delete="${esc(a.id)}">删除</button>`:''}</footer></article>`).join('')||empty()}</div>`;if(user.role==='teacher')$('[data-announcement-add]').onclick=()=>openRecord('announcements');document.querySelectorAll('[data-announcement-read]').forEach(b=>b.onclick=()=>markAnnouncementRead(b.dataset.announcementRead));document.querySelectorAll('[data-announcement-delete]').forEach(b=>b.onclick=()=>removeRecord('announcements',b.dataset.announcementDelete))}
function formatDateTime(value){if(!value)return'';const d=new Date(value);return Number.isNaN(d.getTime())?esc(value):d.toLocaleString('zh-CN')}
async function markAnnouncementRead(id){await api(`/announcements/${id}/read`,{method:'POST',body:{}});await refresh();renderNav();if(page==='announcements')renderAnnouncements()}
function showUnreadAnnouncement(){const a=(state.unread_announcements||[])[0];if(!a)return;$('#announcement-popup-level').textContent=a.level||'课题组公告';$('#announcement-popup-title').textContent=a.title;$('#announcement-popup-meta').textContent=`${a.author||'课题组教师'} · ${formatDateTime(a.published_at)}`;$('#announcement-popup-content').textContent=a.content;$('#announcement-popup').dataset.id=a.id;$('#announcement-popup').showModal()}
document.querySelectorAll('[data-announcement-popup-close]').forEach(b=>b.onclick=async()=>{const d=$('#announcement-popup'),id=d.dataset.id;d.close();if(id)await markAnnouncementRead(id)});

function renderPlanner(){const year=plannerDate.getFullYear(),month=plannerDate.getMonth(),first=new Date(year,month,1),days=new Date(year,month+1,0).getDate(),offset=(first.getDay()+6)%7;const events=state.events||[],todos=state.todos||[];const cells=[];for(let i=0;i<offset;i++)cells.push('<div class="calendar-day muted"></div>');for(let day=1;day<=days;day++){const date=`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`,dayEvents=events.filter(x=>x.date===date),dayTodos=todos.filter(x=>x.date===date);cells.push(`<button class="calendar-day" data-plan-date="${date}"><b>${day}</b>${dayEvents.slice(0,2).map(x=>`<span class="calendar-event">${esc(x.time||'')} ${esc(x.title)}</span>`).join('')}${dayTodos.slice(0,2).map(x=>`<span class="calendar-todo ${x.completed?'done':''}">✓ ${esc(x.title)}</span>`).join('')}${dayEvents.length+dayTodos.length>4?`<small>另有 ${dayEvents.length+dayTodos.length-4} 项</small>`:''}</button>`)}const pending=todos.filter(x=>!x.completed),done=todos.filter(x=>x.completed);$('#page').innerHTML=`<div class="planner-layout"><section class="panel calendar-panel"><div class="panel-header"><button class="icon-button" data-month-prev>‹</button><div><small class="eyebrow">MONTHLY PLAN</small><h2>${year} 年 ${month+1} 月</h2></div><button class="icon-button" data-month-next>›</button></div><div class="calendar-weekdays">${['一','二','三','四','五','六','日'].map(x=>`<span>${x}</span>`).join('')}</div><div class="calendar-grid">${cells.join('')}</div></section><section class="panel todo-panel"><div class="panel-header"><div><small class="eyebrow">MY TO-DO</small><h2>个人待办清单</h2></div><button class="button primary" data-todo-add>＋ 新增</button></div><div class="todo-list">${[...pending,...done].map(t=>`<article class="todo-item ${t.completed?'done':''}"><button class="todo-check" data-todo-toggle="${esc(t.id)}" aria-label="切换完成状态">${t.completed?'✓':'○'}</button><div><b>${esc(t.title)}</b><small>${esc(t.date)}${t.note?` · ${esc(t.note)}`:''}</small></div><button class="icon-button" data-todo-delete="${esc(t.id)}" aria-label="删除">×</button></article>`).join('')||empty()}</div></section></div>`;$('[data-month-prev]').onclick=()=>{plannerDate=new Date(year,month-1,1);renderPlanner()};$('[data-month-next]').onclick=()=>{plannerDate=new Date(year,month+1,1);renderPlanner()};$('[data-todo-add]').onclick=()=>openRecord('todos');document.querySelectorAll('[data-plan-date]').forEach(b=>b.onclick=()=>{openRecord('todos');const input=$('#record-form [name="date"]');if(input)input.value=b.dataset.planDate});document.querySelectorAll('[data-todo-toggle]').forEach(b=>b.onclick=()=>toggleTodo(b.dataset.todoToggle));document.querySelectorAll('[data-todo-delete]').forEach(b=>b.onclick=()=>removeRecord('todos',b.dataset.todoDelete))}
async function toggleTodo(id){const item=(state.todos||[]).find(x=>x.id===id);if(!item)return;await api(`/records/todos/${id}`,{method:'PUT',body:{completed:!item.completed}});await refresh();renderPlanner()}

function allowedFields(type){return configs[type].fields.filter(f=>user.role==='teacher'||!f.teacher)}
function openRecord(type,id){if(type==='reports')return MedAIReportTasks.open({state,user,api,refresh,toast,fieldHtml,collectAttachments},id?(state.reports||[]).find(r=>r.id===id):null);editingType=type;editingId=id||null;const cfg=configs[type],record=id?(state[type]||[]).find(x=>x.id===id):{};$('#dialog-eyebrow').textContent=id?'EDIT RECORD':'NEW RECORD';$('#dialog-title').textContent=(id?'编辑':'新增')+(type==='events'&&user.role==='student'?'预约':cfg.singular);$('#record-form').dataset.type=type;$('#form-fields').innerHTML=allowedFields(type).map(f=>fieldHtml(f,type==='projects'&&f.key==='status'?(record?.status||'进行中'):record&&record[f.key])).join('');$('#record-dialog').showModal()}
function fieldHtml(f,v){const attrs=`name="${f.key}" ${f.required?'required':''}`;let control;if(f.type==='select')control=`<select ${attrs} ${f.key==='status'?`data-status="${esc(v||'')}" data-status-select`:''}><option value="">请选择</option>${f.options.map(o=>`<option value="${esc(o)}" ${String(v??'')===o?'selected':''}>${esc(o)}</option>`).join('')}</select>`;else if(f.type==='member-group')control=`<input type="text" ${attrs} value="${esc(v)}" maxlength="40" list="member-group-suggestions" placeholder="例如：医学影像组；留空表示未分组"><datalist id="member-group-suggestions">${memberGroupNames().map(group=>`<option value="${esc(group)}"></option>`).join('')}</datalist><small class="subtext">输入新组名即可创建，也可以选择已有小组。</small>`;else if(f.type==='textarea')control=`<textarea ${attrs}>${esc(v)}</textarea>`;else if(f.type==='file')control=`<div class="attachment-picker">${attachmentLinks(v)}<input type="hidden" name="attachments" value="${esc(JSON.stringify(Array.isArray(v)?v:[]))}"><input type="file" name="attachments_files" multiple accept="image/*,.pdf,.doc,.docx"><small>支持图片、PDF、Word；单个文件不超过 25 MB，最多 10 个附件。</small></div>`;else control=`<input type="${f.type}" value="${esc(v)}" ${attrs}>`;return `<div class="field ${f.full?'full':''}"><label>${f.label}${f.required?' *':''}</label>${control}</div>`}
function attachmentLinks(items){return Array.isArray(items)&&items.length?`<div class="attachment-list">${items.map(a=>`<a href="${esc(a.url||'/api/attachments/'+a.id)}" target="_blank" rel="noopener">⇩ ${esc(a.filename)} <small>${formatBytes(a.size)}</small></a>`).join('')}</div>`:''}
function formatBytes(n){n=Number(n)||0;return n>1048576?`${(n/1048576).toFixed(1)} MB`:`${Math.max(1,Math.round(n/1024))} KB`}
async function collectAttachments(form,scope={}){const hidden=form.querySelector('[name="attachments"]');let items=[];try{items=JSON.parse(hidden?.value||'[]')}catch(e){}const files=[...(form.querySelector('[name="attachments_files"]')?.files||[])];if(items.length+files.length>10)throw new Error('每条记录最多上传 10 个附件');for(const file of files){if(file.size>25*1024*1024)throw new Error(`${file.name} 超过 25 MB`);const data=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file)});const result=await api('/attachments',{method:'POST',body:{filename:file.name,mime_type:file.type,data,...scope}});items.push(result.attachment)}return items}
$('#record-form').onsubmit=async e=>{e.preventDefault();const body=Object.fromEntries(new FormData(e.currentTarget));try{if(e.currentTarget.querySelector('[name="attachments_files"]'))body.attachments=await collectAttachments(e.currentTarget);delete body.attachments_files;['week','progress','year','duration'].forEach(k=>{if(body[k]!=='')body[k]=Number(body[k])});await api(`/records/${editingType}${editingId?'/'+editingId:''}`,{method:editingId?'PUT':'POST',body});$('#record-dialog').close();await refresh();toast(editingId?'记录已更新':'记录已提交')}catch(err){toast(err.message)}};
document.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>$('#record-dialog').close());
async function removeRecord(type,id){if(!confirm('确定删除这条记录吗？'))return;try{await api(`/records/${type}/${id}`,{method:'DELETE'});await refresh();toast('记录已删除')}catch(err){toast(err.message)}}

function renderAccounts(){
 if(user.role!=='teacher')return setPage('dashboard');const accounts=state.accounts||[];
 const requests=(state.teacher_registrations||[]).filter(r=>r.status==='pending');
 const studentRequests=(state.student_registrations||[]).filter(r=>r.status==='pending');
 const platformTeachers=state.platform_teachers||[];
 const platformSection=user.is_platform_admin?`<section class="panel" style="margin-top:14px"><div class="panel-header"><div><small class="eyebrow">PLATFORM ADMINISTRATION</small><h2>全部课题组教师账号</h2></div><span class="badge">${platformTeachers.length} 位教师</span></div><p class="subtext">平台管理员可管理教师登录权限，但不会进入其他课题组查看业务数据。</p><div class="account-grid">${platformTeachers.map(t=>`<article class="account-card"><span class="role-chip">${t.is_platform_admin?'平台管理员':'课题组负责人'}</span><b>${esc(t.name)}</b><span>${esc(t.group_name||'未命名课题组')}</span><small class="subtext">@${esc(t.username)} · ${t.active?'正常':'已停用'}${t.force_password?' · 等待修改临时密码':''}</small><footer><button class="button" data-platform-reset="${esc(t.id)}">重置密码</button>${t.id!==user.id?`<button class="button ${t.active?'danger':''}" data-platform-toggle="${esc(t.id)}" data-active="${t.active?1:0}">${t.active?'停用':'启用'}</button>`:'<span class="subtext">当前管理员</span>'}</footer></article>`).join('')}</div></section>`:'';
 const isOwner=state.research_group?.owner_user_id===user.id;
 $('#page').innerHTML=`<section class="panel"><div class="panel-header"><div><small class="eyebrow">CURRENT TENANT</small><h2>${esc(state.research_group?.name||'我的课题组')}</h2></div><div class="toolbar-group"><span class="group-code" title="学生申请时填写">${esc(state.research_group?.join_code||'未生成')}</span>${isOwner?'<button class="button" data-group-settings>修改课题组</button>':''}</div></div><p class="subtext">识别码用于学生申请入组；本组账号、项目、周报、成果和预约与其他课题组完全隔离。</p></section>${studentRequests.length?`<section class="panel" style="margin-top:14px"><div class="panel-header"><div><small class="eyebrow">STUDENT APPLICATIONS</small><h2>待审核学生入组申请</h2></div><span class="badge orange">${studentRequests.length} 条</span></div><div class="application-grid">${studentRequests.map(r=>`<article class="account-card"><span class="role-chip">申请加入本组</span><b>${esc(r.name)}</b><span>@${esc(r.username)}</span><small class="subtext">${esc(r.email||'未填写邮箱')} · ${formatDateTime(r.created_at)}</small><footer><button class="button primary" data-student-approve="${esc(r.id)}">同意入组</button><button class="button danger" data-student-reject="${esc(r.id)}">拒绝</button></footer></article>`).join('')}</div></section>`:''}${platformSection}${requests.length?`<section class="panel" style="margin-top:14px"><div class="panel-header"><div><small class="eyebrow">TEACHER APPLICATIONS</small><h2>平台待审核教师申请</h2></div><span class="badge orange">${requests.length} 条</span></div><div class="account-grid">${requests.map(r=>`<article class="account-card"><span class="role-chip">待创建独立课题组</span><b>${esc(r.name)}</b><span>${esc(r.group_name)} · ${esc(r.institution)}</span><small class="subtext">@${esc(r.username)} · ${esc(r.email)}</small><footer><button class="button primary" data-registration-approve="${esc(r.id)}">批准并创建独立课题组</button><button class="button danger" data-registration-reject="${esc(r.id)}">拒绝</button></footer></article>`).join('')}</div></section>`:''}<div class="page-toolbar"><div class="toolbar-group"><button class="button primary" data-account-add>＋ 创建本组账号</button></div></div><div class="account-grid">${accounts.map(a=>`<article class="account-card"><div class="account-identities">${roleLabels(a).map(label=>`<span class="role-chip">${esc(label)}</span>`).join('')}</div><b>${esc(a.name)}</b><span>@${esc(a.username)} · ${a.active?'正常':'已停用'}</span><small class="subtext">${a.force_password?'等待首次修改密码':'密码已更新'}</small><footer><button class="button" data-account-roles="${esc(a.id)}">设置身份</button>${a.id!==user.id?`<button class="button" data-reset-password="${esc(a.id)}">重置密码</button><button class="button danger" data-account-delete="${esc(a.id)}">删除</button>`:'<span class="subtext">当前账号</span>'}</footer></article>`).join('')}</div>`;
 document.querySelectorAll('[data-account-roles]').forEach(button=>button.onclick=()=>openAccountRoles(button.dataset.accountRoles));
 $('[data-account-add]').onclick=openAccountDialog;document.querySelectorAll('[data-reset-password]').forEach(b=>b.onclick=()=>resetAccount(b.dataset.resetPassword));document.querySelectorAll('[data-account-delete]').forEach(b=>b.onclick=()=>deleteAccount(b.dataset.accountDelete));
 if($('[data-group-settings]'))$('[data-group-settings]').onclick=openGroupSettings;
 document.querySelectorAll('[data-student-approve]').forEach(b=>b.onclick=()=>reviewStudentRegistration(b.dataset.studentApprove,'approve'));
 document.querySelectorAll('[data-student-reject]').forEach(b=>b.onclick=()=>reviewStudentRegistration(b.dataset.studentReject,'reject'));
 document.querySelectorAll('[data-registration-approve]').forEach(b=>b.onclick=()=>reviewTeacherRegistration(b.dataset.registrationApprove,'approve'));
 document.querySelectorAll('[data-registration-reject]').forEach(b=>b.onclick=()=>reviewTeacherRegistration(b.dataset.registrationReject,'reject'));
 document.querySelectorAll('[data-platform-reset]').forEach(b=>b.onclick=()=>resetPlatformTeacher(b.dataset.platformReset));
 document.querySelectorAll('[data-platform-toggle]').forEach(b=>b.onclick=()=>togglePlatformTeacher(b.dataset.platformToggle,b.dataset.active!=='1'));
}
async function reviewStudentRegistration(id,action){try{await api(`/student-registrations/${id}/${action}`,{method:'POST',body:{}});await refresh();toast(action==='approve'?'学生已加入课题组':'学生申请已拒绝')}catch(err){toast(err.message)}}
function openGroupSettings(){const form=$('#group-settings-form');form.reset();form.elements.name.value=state.research_group?.name||'';$('#group-code-preview').textContent=state.research_group?.join_code||'未生成';$('#group-settings-error').textContent='';$('#group-settings-dialog').showModal()}
document.querySelectorAll('[data-group-close]').forEach(b=>b.onclick=()=>$('#group-settings-dialog').close());
$('#group-settings-form').onsubmit=async e=>{e.preventDefault();const body=Object.fromEntries(new FormData(e.currentTarget));body.regenerate_code=Boolean(body.regenerate_code);try{await api('/research-group',{method:'PUT',body});$('#group-settings-dialog').close();await refresh();$('#brand-name').textContent=state.research_group?.name||'我的课题组';toast('课题组设置已更新')}catch(err){$('#group-settings-error').textContent=err.message}};
async function reviewTeacherRegistration(id,action){try{await api(`/teacher-registrations/${id}/${action}`,{method:'POST',body:{}});await refresh();render();toast(action==='approve'?'教师账号已启用':'教师申请已拒绝')}catch(err){toast(err.message)}}
async function resetPlatformTeacher(id){const password=prompt('请输入新的教师临时密码（至少 8 位，含字母和数字/符号）：');if(!password)return;try{await api(`/platform/teachers/${id}`,{method:'PUT',body:{password}});await refresh();render();toast('教师密码已重置，原登录会话已失效')}catch(err){toast(err.message)}}
async function togglePlatformTeacher(id,active){if(!confirm(`确定${active?'启用':'停用'}该教师账号吗？`))return;try{await api(`/platform/teachers/${id}`,{method:'PUT',body:{active}});await refresh();render();toast(active?'教师账号已启用':'教师账号已停用')}catch(err){toast(err.message)}}
function openAccountRoles(id){
 const account=(state.accounts||[]).find(item=>String(item.id)===String(id));if(!account)return;
 const form=$('#account-roles-form');form.dataset.id=account.id;
 $('#account-roles-name').textContent=account.name+'（'+account.username+'）';
 $('#account-base-role').textContent=account.role==='teacher'?'教师':'学生';
 form.elements.finance.checked=(account.roles||[]).includes('finance');
 $('#account-roles-error').textContent='';$('#account-roles-dialog').showModal();
}
 document.querySelectorAll('[data-account-roles-close]').forEach(button=>button.onclick=()=>$('#account-roles-dialog').close());
 $('#account-roles-form').onsubmit=async event=>{
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;
  try{await api('/accounts/'+form.dataset.id,{method:'PUT',body:{extra_roles:form.elements.finance.checked?['finance']:[]}});$('#account-roles-dialog').close();await refresh();toast('账号身份已更新，原有教师或学生身份保留')}
  catch(error){$('#account-roles-error').textContent=error.message}finally{button.disabled=false}
 };
function openAccountDialog(){editingType='account';editingId=null;$('#dialog-eyebrow').textContent='CREATE ACCOUNT';$('#dialog-title').textContent='创建成员账号';$('#record-form').dataset.type='account';$('#form-fields').innerHTML=`<div class="field"><label>登录账号 *</label><input name="username" required></div><div class="field"><label>姓名 *</label><input name="name" required></div><div class="field"><label>角色 *</label><select name="role"><option value="student">学生</option><option value="teacher">老师</option></select></div><div class="field"><label>初始密码 *</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div><label class="identity-option full"><input type="checkbox" name="finance">同时添加财务管理身份</label>`;$('#record-dialog').showModal()}
async function resetAccount(id){const password=prompt('请输入新的临时密码（至少 8 位）：');if(!password)return;try{await api('/accounts/'+id,{method:'PUT',body:{password}});await refresh();toast('临时密码已重置')}catch(err){toast(err.message)}}
async function deleteAccount(id){if(!confirm('确定删除该账号吗？其关联记录会保留但失去账号归属。'))return;try{await api('/accounts/'+id,{method:'DELETE'});await refresh();toast('账号已删除')}catch(err){toast(err.message)}}

const originalRecordSubmit=$('#record-form').onsubmit;
$('#record-form').onsubmit=async e=>{if(e.currentTarget.dataset.type!=='account')return originalRecordSubmit(e);e.preventDefault();const body=Object.fromEntries(new FormData(e.currentTarget));body.extra_roles=e.currentTarget.elements.finance.checked?['finance']:[];delete body.finance;try{await api('/accounts',{method:'POST',body});$('#record-dialog').close();await refresh();toast('账号已创建')}catch(err){toast(err.message)}};

function renderSettings(){if(user.role!=='teacher')return setPage('dashboard');const total=['members','reports','projects','outputs','events','resource_projects','literature','conference_watches'].reduce((s,k)=>s+(state[k]||[]).length,0);$('#page').innerHTML=`<div class="management-summary"><article class="stat"><span>共享数据库记录</span><strong>${total}</strong><small>老师与学生实时共享</small></article><article class="stat"><span>成员账号</span><strong>${(state.accounts||[]).length}</strong><small>角色权限已启用</small></article><article class="stat"><span>存储方式</span><strong>SQLite</strong><small>服务端持久化</small></article></div><section class="panel"><div class="panel-header"><div><small class="eyebrow">BACKUP & RESTORE</small><h2>研究数据备份</h2></div></div><p class="subtext">导出成员、周报、项目、成果、预约、组内共享资源与会议关注的 JSON 备份；导入时可追加或覆盖。财务台账请在财务页面单独导出，完整迁移请使用数据库备份。</p><div class="toolbar-group" style="margin-top:16px"><button class="button primary" data-full-export>导出研究数据备份</button><button class="button" data-import>导入备份</button></div></section><section class="panel" style="margin-top:14px"><div class="panel-header"><div><small class="eyebrow">PROMOTION READY</small><h2>推广准备情况</h2></div></div>${[['多身份权限','已完成'],['密码哈希与会话','已完成'],['共享持久化数据库','已完成'],['操作审计','已完成'],['HTTPS 与公网域名','部署时配置'],['邮件通知与组织单点登录','后续接入']].map(x=>`<div class="progress-row"><div><b>${x[0]}</b><small>${x[1]}</small></div><span class="badge ${x[1]==='已完成'?'':'orange'}">${x[1]}</span></div>`).join('')}</section>`;$('[data-full-export]').onclick=()=>download('zhixing-full-backup.json',JSON.stringify(Object.fromEntries(['members','reports','projects','outputs','events','resource_projects','literature','conference_watches'].map(k=>[k,state[k]||[]])),null,2));$('[data-import]').onclick=openImport}

let importPayload=null;
function openImport(){importPayload=null;$('#import-file').value='';$('#import-preview').textContent='尚未选择文件';$('#import-dialog').showModal()}
document.querySelectorAll('[data-import-close]').forEach(b=>b.onclick=()=>$('#import-dialog').close());
$('#import-file').onchange=async e=>{
 const input=e.currentTarget,file=input.files[0];
 importPayload=null;$('#import-preview').textContent='尚未选择文件';
 if(!file)return;
 try{
  if(!/\.json$/i.test(file.name))throw new Error('请选择 .json 文件');
  const raw=JSON.parse(await file.text());
  if(input.files[0]!==file)return;
  if(!raw||typeof raw!=='object')throw new Error('JSON 数据格式无效');
  importPayload=Array.isArray(raw)?{[page]:raw}:raw;
  const n=Object.values(importPayload).reduce((sum,items)=>sum+(Array.isArray(items)?items.length:0),0);
  $('#import-preview').textContent=`已识别 ${n} 条记录`;
 }catch(err){if(input.files[0]===file)$('#import-preview').textContent='仅支持平台导出的 .json 文件'}
};
$('#import-form').onsubmit=async e=>{e.preventDefault();if(!importPayload)return toast('请选择有效备份文件');try{await api('/import',{method:'POST',body:{data:importPayload,replace:$('#replace-data').checked}});$('#import-dialog').close();await refresh();toast('数据导入成功')}catch(err){toast(err.message)}};
function download(name,content){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([content],{type:'application/json'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),500)}

document.addEventListener('change',e=>{if(e.target.matches('select[data-status-select]'))e.target.dataset.status=e.target.value});
$('#global-search').oninput=e=>{query=e.target.value;if(page==='dashboard')setPage(user.role==='teacher'?'members':'projects');else render()};
const mobileNav=window.matchMedia('(max-width: 760px)');
function closeMobileNav(){document.body.classList.remove('sidebar-open');$('.sidebar').inert=mobileNav.matches;$('#sidebar-backdrop').hidden=true;$('#sidebar-toggle').setAttribute('aria-expanded',String(!mobileNav.matches&&!document.body.classList.contains('sidebar-collapsed')))}
$('#sidebar-toggle').onclick=()=>{if(mobileNav.matches){const open=document.body.classList.toggle('sidebar-open');$('.sidebar').inert=!open;$('#sidebar-backdrop').hidden=!open;$('#sidebar-toggle').setAttribute('aria-expanded',String(open))}else{document.body.classList.toggle('sidebar-collapsed');closeMobileNav()}};
$('#sidebar-backdrop').onclick=closeMobileNav;
mobileNav.addEventListener('change',closeMobileNav);
$('#user-menu').addEventListener('click',e=>{if(e.target.closest('button'))$('#user-menu').open=false});
document.addEventListener('click',e=>{if(!$('#user-menu').contains(e.target))$('#user-menu').open=false});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeMobileNav();$('#user-menu').open=false}if(e.key==='/'&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.target.closest('input,textarea,select,[contenteditable="true"]')&&!document.querySelector('dialog[open]')&&user){e.preventDefault();$('#global-search').focus()}});
closeMobileNav();
$('#theme-button').onclick=()=>{const dark=document.documentElement.dataset.theme==='dark';document.documentElement.dataset.theme=dark?'light':'dark';localStorage.setItem('zhixing-theme',dark?'light':'dark')};document.documentElement.dataset.theme=localStorage.getItem('zhixing-theme')||'light';$('#today').textContent=new Intl.DateTimeFormat('zh-CN',{weekday:'long',month:'long',day:'numeric'}).format(new Date());

(async function boot(){try{const result=await api('/me');if(result.user){user=result.user;csrf=result.csrf;await refresh();showApp()}else showAuth()}catch(e){showAuth();$('#login-error').textContent=e.message}})();
})();
