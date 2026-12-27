(function () {
 'use strict';
 let ctx, detailId = null, detailTab = 'overview';
 const deleting = new Set();
 const standardTypes = ['论文','专利','软著'];
 const selection = {type:'', group:'', responsible:'', stage:'', year:'', view:'list', sort:'deadline', attention:false, showEmpty:false};
 const $ = selector => document.querySelector(selector);
 const unique = values => [...new Set(values.filter(Boolean))].sort((a,b)=>String(a).localeCompare(String(b),'zh-CN',{numeric:true}));
 const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const today = () => {const date=new Date();return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;};
 const flow = type => ctx.state.output_workflows[type] || ctx.state.output_other_workflow;
 const completed = item => ctx.state.output_completed_stages.includes(item.stage);
 const overdue = item => Boolean(item.deadline && item.deadline < today() && !completed(item));
 const records = () => ctx.state.outputs || [];
 const allItems = () => records().map(item => {
  const group = ctx.state.output_member_groups?.[item.id];
  return group && !String(item.group || '').trim() ? {...item, group} : item;
 });
 const current = () => allItems().find(item => item.id === detailId);
 const dateTime = value => value ? new Date(value).toLocaleString('zh-CN') : '—';
 const typeClass = type => ({'论文':'paper','专利':'patent','软著':'software'}[type] || 'other');
 const stageBadge = item => `<span class="out-stage ${completed(item)?'done':/返修|补正|拒稿/.test(item.stage)?'attention':''}" data-status="${esc(item.stage)}">${esc(item.stage)}</span>`;
 const deadlineLabel = item => `<span class="${overdue(item)?'out-overdue':''}">${esc(item.deadline || '未设置')}${overdue(item)?' · 已逾期':''}</span>`;
 const options = (values, selected, allLabel) => `<option value="">${allLabel}</option>${values.map(value=>`<option value="${esc(value)}" ${String(selected)===String(value)?'selected':''}>${esc(value)}</option>`).join('')}`;
 const memberNames = () => unique((ctx.state.members || []).map(member => member.name).concat(ctx.user.name));
 const groupNames = () => unique([
  ...(ctx.state.member_group_options ?? (ctx.state.members || []).map(member => member.group)),
  ...allItems().map(item => item.group),
 ]);
 function selectItems(items, selected, query, isCompleted, date) {
  const search=String(query||'').trim().toLowerCase();
  return items.filter(item=>(!selected.type||item.type===selected.type)
   &&(!selected.group||selected.group===(item.group?'g:'+item.group:'ungrouped'))
   &&(!selected.responsible||item.responsible===selected.responsible)
   &&(!selected.stage||item.stage===selected.stage)
   &&(!selected.year||String(item.year)===selected.year)
   &&(!selected.attention||(item.deadline&&item.deadline<date&&!isCompleted(item)))
   &&(!search||JSON.stringify(item).toLowerCase().includes(search)))
   .sort((a,b)=>selected.sort==='title'?a.title.localeCompare(b.title,'zh-CN'):selected.sort==='updated'?String(b.updated_at||'').localeCompare(String(a.updated_at||''))
    :Number(isCompleted(a))-Number(isCompleted(b))||String(a.deadline||'9999').localeCompare(String(b.deadline||'9999'))||String(b.updated_at||'').localeCompare(String(a.updated_at||'')));
 }
 function render(context) {
  ctx=context;ensureDialogs();
  const items=allItems(),shown=selectItems(items,selection,ctx.query,completed,today());
  const extraTypes=unique(items.map(item=>item.type).filter(type=>!standardTypes.includes(type)));
  const types=[...standardTypes,...extraTypes];
  const typeTabs=['',...types].map(type=>
   `<button class="${selection.type===type?'active':''}" data-out-type="${esc(type)}" aria-pressed="${selection.type===type}">${esc(type||'全部')} <span>${type?items.filter(item=>item.type===type).length:items.length}</span></button>`
  ).join('');
  const createType=standardTypes.find(type=>type===selection.type)||'';
  const stages=selection.type?flow(selection.type).stages:unique(items.map(item=>item.stage));
  const openCount=items.filter(item=>!completed(item)).length;
  const dueCount=items.filter(overdue).length;
  const pendingTasks=items.reduce((sum,item)=>sum+item.tasks.filter(task=>!task.done).length,0);
  $('#page').innerHTML=`<div class="out-header"><div><p class="eyebrow">RESEARCH OUTCOMES</p><p class="out-intro">从第一份构思到最终成果，每一步都有记录。</p></div><div class="toolbar-group"><button class="button" data-out-export ${shown.length?'':'disabled'}>⇩ 导出当前结果</button><button class="button primary" data-out-new>＋ 新建${createType||'成果'}</button></div></div>
   <div class="out-stats"><article><span>成果总数</span><strong>${items.length}</strong><small>论文 · 专利 · 软著</small></article><article><span>正在推进</span><strong>${openCount}</strong><small>持续跟进中的成果</small></article><article><span>已完成 / 已结束</span><strong>${items.length-openCount}</strong><small>完整过程仍可回看</small></article><button class="${selection.attention?'selected':''}" data-out-overdue aria-pressed="${selection.attention?'true':'false'}"><span>逾期成果</span><strong>${dueCount}</strong><small>点击筛选 · 另有 ${pendingTasks} 项未完成待办</small></button></div>
   <section class="out-filter-panel" aria-label="成果筛选"><div class="out-topline"><div class="out-tabs" role="group" aria-label="成果类型">${typeTabs}</div><div class="out-views" role="group" aria-label="查看方式"><button data-out-view="list" class="${selection.view==='list'?'active':''}" aria-pressed="${selection.view==='list'}">☷ 列表</button><button data-out-view="board" class="${selection.view==='board'?'active':''}" aria-pressed="${selection.view==='board'}">▥ 看板</button></div></div>
    <div class="out-filter-grid"><label>成果类型<select data-out-filter="type">${options(types,selection.type,'全部类型')}</select></label><label>所属小组<select data-out-filter="group"><option value="">全部小组</option><option value="ungrouped" ${selection.group==='ungrouped'?'selected':''}>未分组</option>${groupNames().map(group=>`<option value="${esc('g:'+group)}" ${selection.group==='g:'+group?'selected':''}>${esc(group)}</option>`).join('')}</select></label><label>负责人<select data-out-filter="responsible">${options(unique(items.map(item=>item.responsible)),selection.responsible,'全部负责人')}</select></label><label>当前阶段<select data-out-filter="stage">${options(stages,selection.stage,'全部阶段')}</select></label><label>年份<select data-out-filter="year">${options(unique(items.map(item=>String(item.year||''))).reverse(),selection.year,'全部年份')}</select></label><label>排序<select data-out-filter="sort">${[['deadline','截止日期优先'],['updated','最近更新优先'],['title','成果名称']].map(([value,label])=>`<option value="${value}" ${selection.sort===value?'selected':''}>${label}</option>`).join('')}</select></label><button class="button ghost" data-out-reset>清空筛选</button></div></section>
   <div class="out-result-count" role="status">显示 <strong>${shown.length}</strong> / ${items.length} 项成果${selection.attention?' <button class="out-filter-chip" data-out-overdue aria-label="取消仅看逾期成果">仅看逾期成果 ×</button>':''}${selection.view==='board'?`<button class="link-button" data-out-empty-columns aria-pressed="${selection.showEmpty?'true':'false'}">${selection.showEmpty?'隐藏空阶段':'显示全部阶段'}</button>`:''}</div>
   ${!shown.length?`<div class="panel out-empty"><span>◇</span><h2>${items.length?'没有符合条件的成果':'从一项成果开始'}</h2><p>${items.length?'调整筛选条件，或清空筛选后查看全部成果。':'建立论文、专利或软著档案，记录每个阶段的进展。'}</p><button class="button primary" ${items.length?'data-out-reset':'data-out-new'}>${items.length?'清空筛选':'＋ 新建成果'}</button></div>`:selection.view==='list'?listView(shown):boardView(shown)}`;
  $('#page').onclick=onPageClick;
  $('#page').onchange=event=>{
   const {dataset,value}=event.target;
   switch(dataset.outFilter){
    case 'type':selection.type=value;selection.stage='';break;
    case 'group':selection.group=value;break;
    case 'responsible':selection.responsible=value;break;
    case 'stage':selection.stage=value;break;
    case 'year':selection.year=value;break;
    case 'sort':selection.sort=value;break;
    default:return;
   }
   render(ctx);
  };
 }
 function listView(items) {
  return `<div class="panel table-panel out-list"><div class="table-scroll"><table class="data-table"><thead><tr><th>成果名称 / 类型</th><th>小组 / 负责人</th><th>当前阶段</th><th>下一步</th><th>截止日期</th><th>最近更新</th><th>操作</th></tr></thead><tbody>${items.map(item=>`<tr><td><span class="out-type ${typeClass(item.type)}">${esc(item.type)}</span><button class="out-title" data-out-detail="${esc(item.id)}">${esc(item.title)}</button><small${item.type==='论文'&&item.venue?' class="out-venue"':''}>${esc(item.venue||item.project||'尚未设置关联信息')}</small></td><td>${esc(item.group||'未分组')}<small>${esc(item.responsible||'未指定负责人')}</small></td><td>${stageBadge(item)}</td><td class="out-next">${esc(item.next_action||'待安排')}</td><td>${deadlineLabel(item)}</td><td>${esc((item.updated_at||'').slice(0,10)||'—')}</td><td><button class="link-button" data-out-detail="${esc(item.id)}">查看详情</button>${item._can_edit?`<button class="link-button" data-out-advance="${esc(item.id)}">记录进展</button><button class="link-button out-delete" data-out-delete="${esc(item.id)}" aria-label="删除成果：${esc(item.title)}">删除</button>`:''}</td></tr>`).join('')}</tbody></table></div></div>`;
 }
 function boardView(items) {
  const types=selection.type?[selection.type]:unique(items.map(item=>item.type));
  return `<div class="out-boards">${types.map(type=>`<section class="out-board-section"><h2><span class="out-type ${typeClass(type)}">${esc(type)}</span> 阶段看板 <small>${items.filter(item=>item.type===type).length} 项 · ${selection.showEmpty?'横向滚动查看全部阶段':'仅显示有成果的阶段'}</small></h2><div class="out-board">${flow(type).stages.filter(stage=>selection.showEmpty||items.some(item=>item.type===type&&item.stage===stage)).map(stage=>{const cards=items.filter(item=>item.type===type&&item.stage===stage);return `<section class="out-column"><header><strong>${esc(stage)}</strong><span>${cards.length}</span></header><div>${cards.map(item=>`<article class="out-board-card"><button class="out-title" data-out-detail="${esc(item.id)}">${esc(item.title)}</button><p>${esc(item.group||'未分组')} · ${esc(item.responsible||'未指定')}</p><p class="out-card-next">${esc(item.next_action||'下一步待安排')}</p><footer>${deadlineLabel(item)}${item._can_edit?`<button class="link-button" data-out-advance="${esc(item.id)}">推进 →</button><button class="link-button out-delete" data-out-delete="${esc(item.id)}" aria-label="删除成果：${esc(item.title)}">删除</button>`:''}</footer></article>`).join('')||'<p class="out-column-empty">暂无成果</p>'}</div></section>`;}).join('')}</div></section>`).join('')}</div>`;
 }
 function onPageClick(event) {
  const button=event.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-out-type')){selection.type=button.dataset.outType;selection.stage='';render(ctx);}
  else if(button.dataset.outView){selection.view=button.dataset.outView;render(ctx);}
  else if(button.hasAttribute('data-out-reset')){Object.assign(selection,{type:'',group:'',responsible:'',stage:'',year:'',sort:'deadline',attention:false});ctx.query='';ctx.resetSearch();render(ctx);}
  else if(button.hasAttribute('data-out-empty-columns')){selection.showEmpty=!selection.showEmpty;render(ctx);}
  else if(button.hasAttribute('data-out-overdue')){selection.attention=!selection.attention;render(ctx);}
  else if(button.hasAttribute('data-out-new'))openEditor(null);
  else if(button.hasAttribute('data-out-export')){
   const recordsById = new Map(records().map(item => [item.id, item]));
   const selected = selectItems(allItems(),selection,ctx.query,completed,today());
   ctx.download('MedAI成果.json',JSON.stringify(selected.map(item => recordsById.get(item.id)),null,2));
  }
  else if(button.dataset.outDetail)openDetail(button.dataset.outDetail,'overview');
  else if(button.dataset.outAdvance)openDetail(button.dataset.outAdvance,'history',true);
  else if(button.dataset.outDelete)return removeOutput(button.dataset.outDelete,button);
 }
 function ensureDialogs() {
  if($('#out-editor'))return;
  const wrapper=document.createElement('div');
  wrapper.innerHTML=`<dialog id="out-editor" class="out-dialog"><form id="out-editor-form"><header><div><small>OUTCOME PROFILE</small><h2 id="out-editor-title">建立成果档案</h2></div><button type="button" class="icon-button" data-out-close="out-editor" aria-label="关闭成果编辑">×</button></header><div id="out-editor-fields"></div><p class="login-error" id="out-editor-error" role="alert"></p><footer><button type="button" class="button ghost" data-out-close="out-editor">取消</button><button type="submit" class="button primary">保存成果</button></footer></form></dialog>
   <dialog id="out-detail" class="out-dialog out-detail"><div id="out-detail-content"></div></dialog>`;
  document.body.appendChild(wrapper);
  wrapper.onclick=event=>{const button=event.target.closest('[data-out-close]');if(button)$('#'+button.dataset.outClose).close();};
  $('#out-editor-form').onsubmit=saveEditor;
  $('#out-detail-content').onclick=onDetailClick;
 }
 function field(name,label,value='',type='text',required=false,full=false,extra='') {
  return `<label class="out-field ${full?'full':''}"><span>${esc(label)}${required?' *':''}</span>${type==='textarea'?`<textarea name="${name}" ${required?'required':''} ${extra}>${esc(value)}</textarea>`:`<input type="${type}" name="${name}" value="${esc(value)}" ${required?'required':''} ${extra}>`}</label>`;
 }
 function attachmentsField(attachments=[]) {
  return `<div class="out-field full"><span>材料附件</span>${attachments.length?ctx.attachmentLinks(attachments):''}<input type="hidden" name="attachments" value="${esc(JSON.stringify(attachments))}"><input type="file" name="attachments_files" multiple accept="image/*,.pdf,.doc,.docx,.txt,.md,.zip"><small>图片、PDF、Word、TXT、Markdown、ZIP；每个文件不超过 25 MB，每次最多 10 个附件。过程记录中的材料会按时间保留。</small></div>`;
 }
 function openEditor(id) {
  const item=records().find(item=>item.id===id),type=item?.type||(standardTypes.includes(selection.type)?selection.type:'论文');
  const year=item ? item.year ?? '' : new Date().getFullYear();
  const form=$('#out-editor-form');form.dataset.id=id||'';form.dataset.type=type;
  $('#out-editor-title').textContent=item?'编辑成果资料':'建立成果档案';$('#out-editor-error').textContent='';
  $('#out-editor-fields').innerHTML=`<div class="form-grid out-form-grid"><label class="out-field"><span>成果类型 *</span><select name="type" ${item?'disabled':''}>${unique([...standardTypes, ...(item?[type]:[])]).map(value=>`<option ${value===type?'selected':''}>${esc(value)}</option>`).join('')}</select></label>${field('title','成果名称',item?.title||'','text',true)}<div class="out-type-fields full"></div>${field('responsible','负责人',item?.responsible||ctx.user.name,'text',true,false,'list="out-member-options" maxlength="100"')}${field('group','所属小组',item?.group||'','text',false,false,'list="out-group-options" maxlength="40"')}${field('participants','参与成员',item?.participants||'','text',false,true,'placeholder="填写参与成员，使用逗号分隔"')}${field('project','关联项目',item?.project||'','text',false,false,'list="out-project-options"')}${field('year','归属年份',year,'number',year!=='',false,'min="1900" max="2200"')}${field('next_action','下一步计划',item?.next_action||'','textarea',false,true,'maxlength="1000"')}${field('deadline','下一步截止日期',item?.deadline||'','date')}${field('url','链接 / 在线资料',item?.url||'','url')}${field('description','成果说明',item?.description||'','textarea',false,true,'maxlength="6000"')}${attachmentsField(item?.attachments)}<datalist id="out-member-options">${memberNames().map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist><datalist id="out-group-options">${groupNames().map(name=>`<option value="${esc(name)}"></option>`).join('')}</datalist><datalist id="out-project-options">${(ctx.state.projects||[]).map(project=>`<option value="${esc(project.name)}"></option>`).join('')}</datalist></div>`;
  const typeSelect=form.elements.type;
  const setTypeFields=()=>{const definition=flow(typeSelect.value);form.querySelector('.out-type-fields').innerHTML=`<div class="form-grid"><label class="out-field"><span>当前阶段 *</span><select name="stage">${definition.stages.map(stage=>`<option ${item?.stage===stage?'selected':''}>${esc(stage)}</option>`).join('')}</select></label>${field('venue',typeSelect.value==='论文'?'目标期刊 / 会议':'受理 / 登记平台',item?.venue||'')}${field('authors',definition.authors_label,item?.authors||'','text',false,true,'placeholder="按顺序填写，使用逗号分隔"')}${definition.fields.map(([key,label,type])=>field('detail_'+key,label,item?.details?.[key]||'',type)).join('')}</div>`;};
  typeSelect.onchange=setTypeFields;setTypeFields();
  $('#out-editor').showModal();
 }
 async function getAttachments(form) {
  const attachments=await ctx.collectAttachments(form);
  if(form.elements.attachments)form.elements.attachments.value=JSON.stringify(attachments);
  if(form.elements.attachments_files)form.elements.attachments_files.value='';
  return attachments;
 }
 async function saveEditor(event) {
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;$('#out-editor-error').textContent='';
  try{const body=Object.fromEntries(new FormData(form));body.type=form.dataset.id?form.dataset.type:body.type;if(body.year==='')delete body.year;else body.year=Number(body.year);body.details={};for(const key of Object.keys(body)){if(key.startsWith('detail_')){body.details[key.slice(7)]=body[key];delete body[key];}}body.attachments=await getAttachments(form);delete body.attachments_files;
   const result=await ctx.api('/records/outputs'+(form.dataset.id?'/'+form.dataset.id:''),{method:form.dataset.id?'PUT':'POST',body});$('#out-editor').close();await ctx.refresh();openDetail(result.id,'overview');ctx.toast('成果资料已保存，过程历史已保留');
  }catch(error){$('#out-editor-error').textContent=error.message;}finally{button.disabled=false;}
 }
 function openDetail(id,tab='overview',advance=false) {
  detailId=id;detailTab=tab;const item=current();if(!item)return;
  const definition=flow(item.type),root=$('#out-detail-content');
  root.innerHTML=`<header class="out-detail-header"><div><span class="out-type ${typeClass(item.type)}">${esc(item.type)}</span><h2>${esc(item.title)}</h2><p>${esc(item.group||'未分组')} · ${esc(item.responsible||'未指定负责人')} · ${esc(item.year||'—')}</p></div><div class="out-detail-actions">${item._can_edit?`<button class="button danger" data-out-delete="${esc(item.id)}">删除成果</button>`:''}<button class="icon-button" data-out-close="out-detail" aria-label="关闭成果详情">×</button></div></header><div class="out-workspace"><nav class="out-workspace-nav" aria-label="成果详情栏目">${[['overview','◫','成果概览'],['info','☷','资料与任务'],['history','↗',`过程记录 (${item.history.length})`],['files','▣','材料附件']].map(([key,icon,label])=>`<button data-out-detail-tab="${key}" class="${tab===key?'active':''}" aria-pressed="${tab===key}"><i>${icon}</i>${label}</button>`).join('')}<div class="out-workspace-meta"><small>当前成果</small>${stageBadge(item)}<p>${esc(item.next_action||'下一步待安排')}</p></div></nav><div class="out-detail-body">${tab==='overview'?workspaceOverview(item,definition):tab==='info'?overview(item,definition):tab==='history'?historyView(item):filesView(item)}</div></div>`;
  if(!$('#out-detail').open)$('#out-detail').showModal();
  const flowViewport=root.querySelector('.out-flow-scroll'),activeNode=root.querySelector('[aria-current="step"]');
  if(flowViewport&&activeNode)flowViewport.scrollLeft+=activeNode.getBoundingClientRect().left-flowViewport.getBoundingClientRect().left-(flowViewport.clientWidth-activeNode.offsetWidth)/2;
  const activity=$('#out-activity-form');if(activity){activity.onsubmit=saveActivity;activity.elements.kind.onchange=()=>activityFields(item);activityFields(item);if(advance)activity.scrollIntoView({block:'nearest'});}
  const taskForm=$('#out-task-form');if(taskForm)taskForm.onsubmit=saveTask;
 }
 function workspaceOverview(item,definition) {
  const branches=definition.stages.filter(stage=>['拒稿','已撤稿','已结束'].includes(stage));
  const stages=definition.stages.filter(stage=>!branches.includes(stage));
  const active=stages.indexOf(item.stage),visited=new Set([item.stage,...item.history.flatMap(entry=>[entry.from_stage,entry.to_stage]).filter(Boolean)]);
  const previous=active>0?stages[active-1]:null,next=active>=0?stages[active+1]:item.type==='论文'?'待投稿':stages[0];
  const taskDone=item.tasks.filter(task=>task.done).length,taskTotal=item.tasks.length;
  const files=new Map([...item.attachments,...item.history.flatMap(entry=>entry.attachments||[])].map(attachment=>[attachment.id,attachment]));
  const versions=unique([item.details.version,...item.history.map(entry=>entry.version)]);
  const submissions=item.history.filter(entry=>entry.kind==='submission'),revisions=item.history.filter(entry=>entry.kind==='revision');
  const latestRevision=revisions[revisions.length-1];
  return `<section class="out-process-panel"><div class="out-process-heading"><div><span class="out-muted">${item.type==='论文'?'目标期刊 / 会议':'受理 / 登记平台'}</span><strong>${esc(item.venue||'尚未设置')}</strong></div><div class="toolbar-group">${item._can_edit?`${previous?`<button class="button" data-out-stage="${esc(previous)}">‹ 上一阶段</button>`:''}${next?`<button class="button" data-out-stage="${esc(next)}">下一阶段 ›</button>`:''}<button class="button primary" data-out-record>记录进展</button>`:''}</div></div><div class="out-flow-scroll" aria-label="成果阶段流程图"><ol class="out-flow-track">${stages.map((stage,index)=>`<li class="${stage===item.stage?'current':visited.has(stage)?'visited':''}"><button ${item._can_edit?`data-out-stage="${esc(stage)}"`:'disabled'} ${stage===item.stage?'aria-current="step"':''} aria-label="${esc(stage)}${stage===item.stage?'，当前阶段':visited.has(stage)?'，曾到达':''}"><span>${stage===item.stage?'●':visited.has(stage)?'✓':String(index+1).padStart(2,'0')}</span>${esc(stage)}</button></li>`).join('')}</ol></div>${branches.length?`<div class="out-flow-branches"><span>其他结果</span>${branches.map(stage=>`<button ${item._can_edit?`data-out-stage="${esc(stage)}"`:'disabled'} class="${stage===item.stage?'current':''}">${esc(stage)}</button>`).join('')}</div>`:''}<div class="out-current-line"><span class="out-current-dot"></span><strong>当前：${esc(item.stage)}</strong>${item.type==='论文'&&submissions.length?`<span>第 ${submissions.length} 轮投稿${latestRevision&&latestRevision.submission_round===submissions.length?` · 第 ${latestRevision.round} 轮返修`:''}</span>`:''}<span class="out-muted">点击阶段后填写进展并保存，历史会持续保留</span></div></section>
   <div class="out-workspace-stats"><button data-out-detail-tab="info"><span>待办任务<i>✓</i></span><strong>${taskTotal-taskDone}<small>待完成 / 共 ${taskTotal} 项</small></strong></button><button data-out-detail-tab="files"><span>材料附件<i>▣</i></span><strong>${files.size}<small>份归档材料</small></strong></button><button data-out-detail-tab="history"><span>${item.type==='论文'?'稿件版本':'材料版本'}<i>▤</i></span><strong>${versions.length}<small>${esc(item.details.version||'尚未记录版本')}</small></strong></button><button data-out-detail-tab="history"><span>过程记录<i>↗</i></span><strong>${item.history.length}<small>条完整历史</small></strong></button></div>
   <div class="out-workspace-panels"><section class="out-workspace-panel"><header><h3>推进安排</h3>${item._can_edit?'<button class="link-button" data-out-edit>编辑资料</button>':''}</header><div class="out-plan-next"><small>下一步</small><p>${esc(item.next_action||'还没有下一步计划，点击编辑资料进行安排。')}</p></div><dl class="out-plan-meta"><div><dt>负责人</dt><dd>${esc(item.responsible||'未指定')}</dd></div><div><dt>所属小组</dt><dd>${esc(item.group||'未分组')}</dd></div><div><dt>截止日期</dt><dd>${deadlineLabel(item)}</dd></div><div><dt>参与成员</dt><dd>${esc(item.participants||item.authors||'未填写')}</dd></div></dl></section><section class="out-workspace-panel"><header><h3>待办进度</h3><button class="link-button" data-out-detail-tab="info">管理任务 →</button></header><div class="out-task-progress"><div class="out-task-ring" style="--task-progress:${taskTotal?Math.round(taskDone/taskTotal*100):0}"><div><strong>${taskDone}<small> / ${taskTotal}</small></strong><span>已完成任务</span></div></div><div class="out-progress-legend"><p><i></i>已完成 <b>${taskDone}</b></p><p><i></i>待完成 <b>${taskTotal-taskDone}</b></p>${taskTotal?'':'<small>在“资料与任务”中添加具体待办</small>'}</div></div></section></div>
   ${item.type==='论文'&&submissions.length?`<section class="out-workspace-panel out-submission-overview"><header><h3>投稿与返修轨迹</h3><button class="link-button" data-out-detail-tab="history">查看完整记录 →</button></header><div class="out-submission-trail">${submissions.map(entry=>`<article><small>第 ${Number(entry.round)||1} 轮投稿</small><strong>${esc(entry.venue)}</strong><span>${esc((entry.at||'').slice(0,10))}${entry.version?' · '+esc(entry.version):''}</span><p>${revisions.filter(revision=>revision.submission_round===entry.round).length} 轮返修记录</p></article>`).join('')}</div></section>`:''}
   <section class="out-workspace-panel"><header><h3>最近活动</h3><button class="link-button" data-out-detail-tab="history">全部记录 →</button></header><div class="out-recent-activity">${[...item.history].reverse().slice(0,4).map(entry=>`<article><span class="out-activity-marker"></span><div><strong>${esc(entry.content||entry.to_stage||'过程更新')}</strong><small>${esc(dateTime(entry.at))} · ${esc(entry.by||'—')}${entry.to_stage?' · '+esc(entry.to_stage):''}</small></div></article>`).join('')||'<p class="out-muted">暂无活动，记录首次进展后会显示在这里。</p>'}</div></section>`;
 }
 function selectStage(stage) {
  const item=current();openDetail(detailId,'history',true);
  const form=$('#out-activity-form');
  if(stage==='已投稿'&&item.type==='论文')form.elements.kind.value='submission';
  else if(stage==='返修'&&item.type==='论文'&&item.history.some(entry=>entry.kind==='submission'))form.elements.kind.value='revision';
  else form.elements.kind.value='progress';
  activityFields(item);if(form.elements.stage)form.elements.stage.value=stage;
 }
 function overview(item,definition) {
  const info=[[definition.authors_label,item.authors],['参与成员',item.participants],['关联项目',item.project],['期刊 / 平台',item.venue],...definition.fields.map(([key,label])=>[label,item.details[key]]),['创建时间',dateTime(item.created_at)],['最近更新',dateTime(item.updated_at)]];
  return `<div class="out-overview-grid"><section><h3>基本信息</h3><dl class="out-info">${info.map(([label,value])=>`<div><dt>${esc(label)}</dt><dd>${esc(value||'—')}</dd></div>`).join('')}</dl>${item.url&&/^https?:\/\//i.test(item.url)?`<a class="link-button" href="${esc(item.url)}" target="_blank" rel="noopener">打开在线资料 ↗</a>`:''}<h3>成果说明</h3><p class="out-prose">${esc(item.description||'暂无补充说明')}</p><h3>当前流程</h3><ol class="out-stage-path">${definition.stages.map(stage=>`<li class="${stage===item.stage?'current':''}">${esc(stage)}</li>`).join('')}</ol></section><section class="out-task-section"><h3>待办任务 <small>${item.tasks.filter(task=>task.done).length} / ${item.tasks.length} 已完成</small></h3><div class="out-task-list">${item.tasks.map(task=>`<article class="out-task ${task.done?'done':''}"><button class="out-task-toggle" data-out-task="${esc(task.id)}" aria-label="${task.done?'重新打开':'完成'}任务：${esc(task.title)}" ${item._can_edit?'':'disabled'}>${task.done?'✓':'○'}</button><div><strong>${esc(task.title)}</strong><small>${esc(task.assignee||'未指定')} · ${esc(task.deadline||'未设置截止日期')}</small></div></article>`).join('')||'<p class="out-muted">还没有待办任务。</p>'}</div>${item._can_edit?`<form id="out-task-form" class="out-task-form"><h4>新增待办</h4>${field('content','任务内容','','text',true,false,'maxlength="300"')}${field('assignee','任务负责人',item.responsible||'')}${field('deadline','任务截止日期','','date')}<p class="login-error" data-out-form-error role="alert"></p><button class="button" type="submit">＋ 添加任务</button></form>`:''}</section></div>`;
 }
 function filesView(item) {
  const groups=[{title:'成果档案材料',attachments:item.attachments},...item.history.filter(entry=>entry.attachments?.length).map(entry=>({title:`${dateTime(entry.at)} · ${entry.venue||entry.to_stage||'过程记录'}${entry.version?' · '+entry.version:''}`,attachments:entry.attachments}))];
  return `<h3>材料与版本</h3><p class="out-muted">各轮投稿、返修、审查与登记材料按过程记录分别保留。</p>${groups.filter(group=>group.attachments.length).map(group=>`<section class="out-file-group"><h4>${esc(group.title)}</h4>${ctx.attachmentLinks(group.attachments)}</section>`).join('')||'<div class="out-empty"><p>还没有材料附件，可在编辑资料或记录进展时上传。</p></div>'}`;
 }
 function historyView(item) {
  const kinds={created:'建立档案',edited:'资料更新',progress:'阶段推进',submission:'投稿 / 转投',revision:'返修记录',note:'过程备注',task:'新增待办',task_done:'任务更新'};
  return `${item._can_edit?`<form id="out-activity-form" class="out-activity-form"><h3>记录新的进展</h3><label class="out-field"><span>记录类型</span><select name="kind"><option value="progress">阶段推进</option>${item.type==='论文'?'<option value="submission">投稿 / 转投</option><option value="revision">返修记录</option>':''}<option value="note">过程备注</option></select></label><div id="out-activity-fields"></div><p class="login-error" data-out-form-error role="alert"></p><button class="button primary" type="submit">保存过程记录</button></form>`:''}<h3>完整时间线</h3><ol class="out-timeline">${[...item.history].reverse().map(entry=>`<li><span class="out-timeline-dot"></span><article><header><strong>${esc(kinds[entry.kind]||'过程记录')}${entry.kind==='submission'?` · 第 ${Number(entry.round)||1} 轮投稿`:entry.kind==='revision'?` · 第 ${Number(entry.submission_round)||1} 轮投稿 / 第 ${Number(entry.round)||1} 轮返修`:''}</strong><time>${esc(dateTime(entry.at))} · ${esc(entry.by||'—')}</time></header>${entry.from_stage&&entry.to_stage&&entry.from_stage!==entry.to_stage?`<p><span class="badge">${esc(entry.from_stage)}</span> → <span class="badge purple">${esc(entry.to_stage)}</span></p>`:''}${entry.venue?`<p>投稿期刊 / 会议：<b>${esc(entry.venue)}</b></p>`:''}<p class="out-prose">${esc(entry.content||'')}</p>${entry.version?`<p>材料版本：${esc(entry.version)}</p>`:''}${entry.deadline?`<p>截止日期：${esc(entry.deadline)}</p>`:''}${entry.next_action?`<p>下一步：${esc(entry.next_action)}</p>`:''}${entry.changes?`<details><summary>查看字段变化</summary>${Object.entries(entry.changes).map(([key,value])=>`<p>${esc(({title:'名称',responsible:'负责人',group:'小组',stage:'阶段',deadline:'截止日期',next_action:'下一步',authors:'作者 / 发明人',participants:'参与成员',project:'项目',venue:'期刊 / 平台',year:'年份',description:'说明',url:'链接',details:'专属资料',attachments:'附件'})[key]||key)}：${esc(changeValue(value.before))} → ${esc(changeValue(value.after))}</p>`).join('')}</details>`:''}${entry.attachments?.length?ctx.attachmentLinks(entry.attachments):''}</article></li>`).join('')||'<p class="out-muted">暂无过程记录，新的进展会按时间保存在这里。</p>'}</ol>`;
 }
 function changeValue(value) {return value===null||value===undefined||value===''?'未设置':typeof value==='object'?JSON.stringify(value):String(value);}
 function activityFields(item) {
  const kind=$('#out-activity-form').elements.kind.value;
  $('#out-activity-fields').innerHTML=`<div class="form-grid out-form-grid">${kind==='progress'?`<label class="out-field"><span>推进到哪个阶段 *</span><select name="stage">${flow(item.type).stages.map(stage=>`<option ${stage===item.stage?'selected':''}>${esc(stage)}</option>`).join('')}</select></label>`:''}${kind==='submission'?field('venue','本轮投稿期刊 / 会议',item.venue||'','text',true,true):''}${['submission','revision'].includes(kind)?field('version','本轮稿件版本',item.details.version||''):''}${kind!=='note'?field('deadline',kind==='revision'?'本轮返修截止日期':'下一步截止日期',item.deadline||'','date'):''}${kind!=='note'?field('next_action','接下来要做什么',item.next_action||'','text',false,true):''}${field('content',kind==='revision'?'审稿意见与本轮修改说明':'过程说明','','textarea',kind==='note',true,'maxlength="6000" placeholder="记录审稿意见、转投原因、审查通知、补正要求或其他进展"')}${attachmentsField()}</div>`;
 }
 async function saveActivity(event) {
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;form.querySelector('[data-out-form-error]').textContent='';
  try{const body=Object.fromEntries(new FormData(form));body.attachments=await getAttachments(form);delete body.attachments_files;await ctx.api('/outputs/'+detailId+'/activity',{method:'POST',body});await ctx.refresh();openDetail(detailId,'history');ctx.toast('进展已加入时间线');}
  catch(error){form.querySelector('[data-out-form-error]').textContent=error.message;}finally{button.disabled=false;}
 }
 async function saveTask(event) {
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;form.querySelector('[data-out-form-error]').textContent='';
  try{await ctx.api('/outputs/'+detailId+'/activity',{method:'POST',body:{...Object.fromEntries(new FormData(form)),kind:'task'}});await ctx.refresh();openDetail(detailId,'info');ctx.toast('待办任务已添加');}
  catch(error){form.querySelector('[data-out-form-error]').textContent=error.message;}finally{button.disabled=false;}
 }
 async function onDetailClick(event) {
  const button=event.target.closest('button');if(!button)return;
  if(button.dataset.outDetailTab)openDetail(detailId,button.dataset.outDetailTab);
  else if(button.dataset.outStage)selectStage(button.dataset.outStage);
  else if(button.hasAttribute('data-out-record'))openDetail(detailId,'history',true);
  else if(button.hasAttribute('data-out-edit'))openEditor(detailId);
  else if(button.dataset.outDelete)await removeOutput(button.dataset.outDelete,button);
  else if(button.dataset.outTask){const task=current()?.tasks.find(task=>task.id===button.dataset.outTask);if(!task)return;button.disabled=true;try{await ctx.api('/outputs/'+detailId+'/activity',{method:'POST',body:{kind:'task_done',task_id:task.id,done:!task.done}});await ctx.refresh();openDetail(detailId,'info');}catch(error){ctx.toast(error.message);button.disabled=false;}}
 }
 async function removeOutput(id,button) {
  const item=allItems().find(item=>item.id===id);
  if(!item?._can_edit||deleting.has(id))return;
  if(!confirm(`确定删除成果“${item.title}”吗？\n该成果及其过程记录、待办任务和附件关联会一并删除，删除后无法在页面恢复。`))return;
  deleting.add(id);button.disabled=true;
  try {
   await ctx.api('/records/outputs/'+encodeURIComponent(id),{method:'DELETE'});
  } catch(error) {
   ctx.toast(error.message);deleting.delete(id);button.disabled=false;return;
  }
  if(detailId===id){$('#out-detail').close();detailId=null;}
  try{await ctx.refresh();ctx.toast('成果已删除');}
  catch(error){ctx.toast('成果已删除，列表刷新失败，请刷新页面：'+error.message);}
  finally{deleting.delete(id);button.disabled=false;}
 }
 window.MedAIOutputs={render,selectItems,openDetail};
})();
