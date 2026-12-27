(function(){
 'use strict';
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const $=s=>document.querySelector(s);
 let ctx,selection={scope:'mine',category:'',deadline:'',notice:false},identity='';
 function select(items,filters,query=''){
  const q=query.trim().toLowerCase();
  return items.filter(item=>(filters.scope==='team'||item.mine)&&(!filters.category||item.category===filters.category)
   &&(!filters.deadline||filters.deadline==='overdue'&&item.overdue||filters.deadline==='soon'&&item.days_left!=null&&item.days_left>=0&&item.days_left<=7||filters.deadline==='undated'&&!item.deadline)
   &&(!filters.notice||item.notice&&!item.notice.read)&&(!q||[item.title,item.context,item.assignee,item.group].join(' ').toLowerCase().includes(q)));
 }
 const dueText=item=>!item.deadline?'未设置截止日期':item.deadline.length===10?item.deadline:new Date(item.deadline).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false});
 const urgency=item=>item.overdue?'已逾期':item.days_left===0?'今天截止':item.days_left!=null&&item.days_left<=7?`${item.days_left} 天内截止`:'';
 function summary(data,error){
  const counts=data?.counts||{};
  return `<section class="panel wb-summary"><div><span class="wb-summary-icon">✓</span><div><h2>我的待办</h2><p>${error?'待办加载失败，请进入待办页面重试':`${counts.mine||0} 项待处理 · ${counts.overdue||0} 项逾期 · ${counts.soon||0} 项 7 天内截止`}</p></div></div><div class="toolbar-group">${counts.unread?`<span class="badge orange">${counts.unread} 条未读提醒</span>`:''}<button class="button primary" data-go="workbench">查看并处理 →</button></div></section>`;
 }
 function render(context){
  ctx=context;
  const key=ctx.user.id+':'+ctx.user.group_id;if(key!==identity){identity=key;selection={scope:'mine',category:'',deadline:'',notice:false};}
  if(!ctx.data.can_team)selection.scope='mine';
  const items=ctx.data.items||[],shown=select(items,selection,ctx.query),counts=ctx.data.counts||{};
  const categories=[...new Set(items.filter(item=>selection.scope==='team'||item.mine).map(item=>item.category))];
  $('#page').innerHTML=`<div class="page-toolbar"><p class="wb-explainer">汇总个人计划、成果任务、周报修改、讨论预约和报销材料。提醒按北京时间，在截止前 7、3、1 天和逾期时更新。</p><div class="toolbar-group"><button class="button" data-wb-refresh>刷新待办</button><button class="button primary" data-wb-add>＋ 个人待办</button></div></div>
   ${ctx.error?`<div class="notice" role="alert">${esc(ctx.error)}，请点击“刷新待办”重试。</div>`:''}
   <div class="stats"><article class="stat"><span>我的待处理</span><strong>${counts.mine||0}</strong><small>随原始记录状态自动更新</small></article><article class="stat"><span>已逾期</span><strong class="wb-danger">${counts.overdue||0}</strong><small>优先处理或记录延期</small></article><article class="stat"><span>7 天内截止</span><strong>${counts.soon||0}</strong><small>包含今天截止的事项</small></article><article class="stat"><span>未读站内提醒</span><strong>${counts.unread||0}</strong><small>新日期或新提醒阶段重新提示</small></article></div>
   <section class="panel wb-filters" aria-label="待办筛选"><div class="out-tabs"><button data-wb-scope="mine" class="${selection.scope==='mine'?'active':''}" aria-pressed="${selection.scope==='mine'}">我的待办</button>${ctx.data.can_team?`<button data-wb-scope="team" class="${selection.scope==='team'?'active':''}" aria-pressed="${selection.scope==='team'}">全组跟进</button>`:''}</div><label>事项类型<select class="filter" data-wb-filter="category"><option value="">全部类型</option>${categories.map(v=>`<option ${selection.category===v?'selected':''}>${esc(v)}</option>`).join('')}</select></label><label>截止情况<select class="filter" data-wb-filter="deadline">${[['','全部截止情况'],['overdue','已逾期'],['soon','7 天内截止'],['undated','未设置日期']].map(([key,label])=>`<option value="${key}" ${selection.deadline===key?'selected':''}>${label}</option>`).join('')}</select></label><label class="wb-checkbox"><input type="checkbox" data-wb-notice ${selection.notice?'checked':''}>只看未读提醒</label><button class="button ghost" data-wb-reset>清空筛选</button></section>
   <p class="resource-count" role="status">显示 ${shown.length} 项${selection.scope==='team'?' · 财务事项仅按财务身份显示':''}</p><div class="wb-list">${shown.map(card).join('')||`<section class="panel empty"><strong>${ctx.error?'待办暂不可用':items.length?'没有符合条件的待办':'当前没有待办'}</strong><p>已处理事项会随原始记录状态自动移出；也可以新建个人待办。</p></section>`}</div>`;
  $('#page').onclick=onClick;
  $('#page').onchange=e=>{if(e.target.dataset.wbFilter)selection[e.target.dataset.wbFilter]=e.target.value;if(e.target.hasAttribute('data-wb-notice'))selection.notice=e.target.checked;render(ctx)};
 }
 function card(item){
  return `<article class="panel wb-card ${item.overdue?'overdue':''}"><div class="wb-card-main"><div class="wb-labels"><span class="badge purple">${esc(item.category)}</span>${item.notice&&!item.notice.read?'<span class="badge orange">未读提醒</span>':''}${urgency(item)?`<span class="${item.overdue?'wb-danger':'wb-attention'}">${urgency(item)}</span>`:''}${item.official?'<span class="subtext">官网截止</span>':''}</div><h2>${esc(item.title)}</h2>${item.context?`<p>${esc(item.context)}</p>`:''}<div class="wb-meta"><span>负责人：${esc(item.assignee)}</span><span>小组：${esc(item.group)}</span><span class="${item.overdue?'wb-danger':''}">截止：${esc(dueText(item))}</span></div>${item.history?.length?`<details class="wb-history"><summary>延期记录（${item.history.length}）</summary><ol>${[...item.history].reverse().map(entry=>`<li><strong>${esc(entry.before||'未设置')} → ${esc(entry.after)}</strong><p>${esc(entry.reason)}</p><small>${esc(entry.by)} · ${esc(new Date(entry.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}))}</small></li>`).join('')}</ol></details>`:''}</div><div class="wb-card-actions"><button class="button primary" data-wb-open="${esc(item.key)}">前往处理</button>${item.can_complete?`<button class="button" data-wb-complete="${esc(item.key)}">标记完成</button>`:''}${item.can_postpone?`<button class="button ghost" data-wb-postpone="${esc(item.key)}">${item.deadline?'记录延期':'设置截止'}</button>`:''}${item.notice&&!item.notice.read?`<button class="link-button" data-wb-read="${esc(item.key)}">标记提醒已读</button>`:''}</div></article>`;
 }
 function dialog(item){
  $('#wb-postpone-dialog')?.remove();
  const d=document.createElement('dialog');d.id='wb-postpone-dialog';
  d.innerHTML=`<form><header><div><h2>${item.deadline?'记录延期':'设置截止日期'}</h2><p class="subtext">${esc(item.title)}</p></div><button type="button" class="icon-button" data-wb-close aria-label="关闭延期窗口">×</button></header><p class="subtext">原截止：${esc(dueText(item))}。原日期、原因和操作人将永久保留在过程记录中。</p><div class="form-grid"><label class="field full">新的截止日期<input type="date" name="deadline" required></label><label class="field full">${item.deadline?'延期原因':'设置原因'}<textarea name="reason" required maxlength="1000" placeholder="说明原因及后续安排"></textarea></label></div><p class="login-error" role="alert"></p><footer><button type="button" class="button" data-wb-close>取消</button><button class="button primary" type="submit">保存并更新提醒</button></footer></form>`;
  document.body.append(d);d.showModal();
  d.querySelectorAll('[data-wb-close]').forEach(b=>b.onclick=()=>d.close());
  d.querySelector('form').onsubmit=async e=>{e.preventDefault();const button=d.querySelector('[type="submit"]');button.disabled=true;try{const fields=Object.fromEntries(new FormData(e.currentTarget));await ctx.api('/workbench/action',{method:'POST',body:{key:item.key,action:'postpone',expected_deadline:item.deadline,...fields}});d.close();await ctx.refresh();ctx.toast('截止日期和延期记录已保存')}catch(error){d.querySelector('[role="alert"]').textContent=error.message}finally{button.disabled=false}};
 }
 async function onClick(e){
  const b=e.target.closest('button');if(!b)return;
  if(b.dataset.wbScope){selection.scope=b.dataset.wbScope;selection.category='';render(ctx);return;}
  if(b.hasAttribute('data-wb-reset')){selection={scope:selection.scope,category:'',deadline:'',notice:false};ctx.clearSearch();render(ctx);return;}
  if(b.hasAttribute('data-wb-refresh')){await ctx.refresh();return;}
  if(b.hasAttribute('data-wb-add')){ctx.addTodo();return;}
  const key=b.dataset.wbOpen||b.dataset.wbComplete||b.dataset.wbPostpone||b.dataset.wbRead;
  const item=ctx.data.items.find(item=>item.key===key);if(!item)return;
  if(b.dataset.wbOpen){ctx.open(item);return;}
  if(b.dataset.wbPostpone){dialog(item);return;}
  b.disabled=true;try{await ctx.api('/workbench/action',{method:'POST',body:{key,action:b.dataset.wbComplete?'complete':'read',notice_id:item.notice?.id}});await ctx.refresh();ctx.toast(b.dataset.wbComplete?'任务已完成':'提醒已读')}catch(error){ctx.toast(error.message)}finally{b.disabled=false}
 }
 window.MedAIWorkbench={render,select,summary,reset(){identity='';ctx=null;$('#wb-postpone-dialog')?.remove();}};
})();
