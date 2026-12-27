(function(){
 'use strict';
 const $=selector=>document.querySelector(selector);
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const beijing=value=>value&&Number.isFinite(Date.parse(value))?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(new Date(value)):'日期待公布 / 待确认';
 let ctx=null,identity='',data={editions:[]},loaded=false,loading=false,generation=0,timer=null,lastCheck=0,lastDraw=0,clockOffset=0,showExpired=false;
 function remaining(value,now=Date.now()){
  const target=Date.parse(value);if(!value||!Number.isFinite(target))return {state:'pending'};
  const seconds=Math.ceil((target-now)/1000);if(seconds<=0)return {state:'expired'};
  return {state:'active',days:Math.floor(seconds/86400),hours:Math.floor(seconds%86400/3600),minutes:Math.floor(seconds%3600/60),seconds:seconds%60,total:seconds};
 }
 function eventById(catalog,id){for(const edition of catalog.editions||[]){const event=edition.events.find(event=>event.id===id);if(event)return {...edition,...event,edition_key:edition.id};}return null;}
 function resolve(item,catalog){const current=item.mode==='auto'?eventById(catalog,item.event_id):null;return {...item,event:current||item.snapshot||{},unavailable:item.mode==='auto'&&!current};}
 function reset(){generation++;ctx=null;identity='';data={editions:[]};loaded=false;loading=false;lastCheck=0;lastDraw=0;clockOffset=0;showExpired=false;if(timer)clearInterval(timer);timer=null;$('#conference-dialog')?.close();$('#conference-dialogs')?.remove();}
 function render(context){
  const key=context.user.group_id+':'+context.user.id;if(identity!==key){reset();identity=key;}ctx=context;ensureDialog();draw();
  if(!timer)timer=setInterval(()=>{if(ctx?.isActive()){tick();if(!loading&&Date.now()-lastCheck>15*60*1000)load(false);}},1000);
  if(!loaded&&!loading)load(false);
 }
 async function load(force){
  if(loading||!ctx)return;loading=true;const ticket=++generation,context=ctx;lastCheck=Date.now();draw();
  try{
   const result=await context.api(force?'/conferences/refresh':'/conferences/catalog',force?{method:'POST',body:{}}:{});
   if(ticket!==generation)return;
   data=result;loaded=true;clockOffset=Date.parse(result.server_now)-Date.now();
   if(!Number.isFinite(clockOffset))clockOffset=0;
   if($('#conference-dialog')?.open&&$('#conference-form').elements.mode.value==='auto')choices();
  }catch(error){if(ticket!==generation)return;data={...data,error:error.message,stale:true};loaded=true;}
  finally{if(ticket===generation){loading=false;draw();}}
 }
 function counter(value){const left=remaining(value,Date.now()+clockOffset);return left.state==='pending'?'<span class="conference-pending">日期待公布 / 待确认</span>':left.state==='expired'?'<span class="conference-expired">已截止</span>':`<strong>${left.days}<small>天</small> ${String(left.hours).padStart(2,'0')}<small>时</small> ${String(left.minutes).padStart(2,'0')}<small>分</small> ${String(left.seconds).padStart(2,'0')}<small>秒</small></strong>`;}
 function draw(){
  if(!ctx?.isActive())return;lastDraw=Date.now();
  const all=(ctx.state.conference_watches||[]).map(item=>resolve(item,data));
  const now=Date.now()+clockOffset,active=all.filter(item=>remaining(item.event.deadline,now).state==='active'),urgent=active.filter(item=>remaining(item.event.deadline,now).total<=7*86400);
  const shown=all.filter(item=>(showExpired||remaining(item.event.deadline,now).state!=='expired')&&(!ctx.query||[item.event.title,item.event.description,item.event.year,item.event.label,item.note].join(' ').toLowerCase().includes(ctx.query.toLowerCase()))).sort((a,b)=>(Date.parse(a.event.deadline)||Infinity)-(Date.parse(b.event.deadline)||Infinity));
  $('#page').innerHTML=`<div class="conference-heading"><div><p class="eyebrow">CONFERENCE COUNTDOWNS</p><p>选择会议、年份和投稿轮次，自动跟进截稿时间。</p></div><div class="toolbar-group"><button class="button" data-conf-refresh ${loading?'disabled':''}>${loading?'同步中…':'同步公开会议库'}</button><button class="button primary" data-conf-add>＋ 关注会议</button></div></div>
   <section class="conference-source ${data.stale?'stale':''}" aria-label="会议数据来源"><div><a href="https://github.com/ccfddl/ccf-deadlines" target="_blank" rel="noopener">CCFDDL 公开会议数据</a><span>社区维护，截止日期请以会议官网为准。</span></div><small>${data.fetched_at?'最近同步：'+beijing(data.fetched_at)+'（北京时间） · 每 6 小时检查更新':loading?'正在获取公开数据；也可先手动添加。':'尚未获取到公开数据，可使用手动设置。'}${data.stale?' · 当前使用缓存或已保存日期':''}</small>${data.error?`<p role="status">${esc(data.error)}</p>`:''}</section>
   <div class="conference-stats"><article><span>已关注节点</span><strong>${all.length}</strong></article><article><span>尚未截止</span><strong>${active.length}</strong></article><article><span>7 天内截止</span><strong>${urgent.length}</strong></article><article><span>日期待公布 / 待确认</span><strong>${all.filter(item=>remaining(item.event.deadline,now).state==='pending').length}</strong></article></div>
   <div class="conference-toolbar"><p>显示 ${shown.length} / ${all.length} 个节点 · 一个会议可关注多个投稿轮次</p><label><input type="checkbox" data-conf-expired ${showExpired?'checked':''}>显示已截止</label></div>
   <div class="conference-grid">${shown.map(card).join('')||`<section class="panel conference-empty"><h2>${all.length?'没有符合条件的会议节点':'还没有关注的会议'}</h2><p>例如关注 CVPR 的摘要提交和全文截稿，或 MICCAI 的投稿截止。数据源没有的会议可手动设置。</p><button class="button primary" data-conf-add>＋ 关注会议</button></section>`}</div>`;
  $('#page').onclick=onClick;$('#page').onchange=event=>{if(event.target.hasAttribute('data-conf-expired')){showExpired=event.target.checked;draw();}};
 }
 function card(item){
  const event=item.event,left=remaining(event.deadline,Date.now()+clockOffset),urgent=left.state==='active'&&left.total<=7*86400;
  return `<article class="panel conference-card ${urgent?'urgent':''}"><header><div><span class="badge ${item.mode==='auto'?'purple':''}">${item.mode==='auto'?'自动同步':'手动设置'}</span> <span class="badge">${esc(scopeLabel(item))}</span>${event.rank&&event.rank!=='N'?` <span class="badge">CCF ${esc(event.rank)}</span>`:''}<h2>${esc(event.title)} <span>${esc(event.year)}</span></h2><p>${esc(event.label)} · ${esc(event.round_label||'')}</p></div>${item._can_edit?`<div class="row-actions"><button data-conf-edit="${esc(item.id)}">设置</button><button data-conf-remove="${esc(item.id)}">取消关注</button></div>`:''}</header><div class="conference-countdown" data-conf-clock="${esc(event.deadline||'')}">${counter(event.deadline)}</div><dl><div><dt>北京时间</dt><dd>${beijing(event.deadline)}</dd></div><div><dt>原始时间</dt><dd>${esc(event.original_time||'待公布')} ${esc(event.timezone||'时区待确认')}</dd></div>${event.conference_dates?`<div><dt>会议日期</dt><dd>${esc(event.conference_dates)}</dd></div>`:''}${event.place?`<div><dt>举办地点</dt><dd>${esc(event.place)}</dd></div>`:''}</dl>${item.unavailable?'<p class="conference-warning">公开数据中暂未找到此节点，保留添加时的日期，请核对官网。</p>':''}${item.note?`<p class="conference-note">${esc(item.note)}</p>`:''}<footer>${event.website&&/^https?:\/\//i.test(event.website)?`<a href="${esc(event.website)}" target="_blank" rel="noopener">查看会议官网 ↗</a>`:'<span>官网链接待补充</span>'}<small>${esc(item.submitted_by||'课题组成员')} 添加</small></footer></article>`;
 }
 function scopeLabel(item) {
  if (item.visibility === 'subgroup') return item.shared_group || '指定小组';
  if (item.visibility === 'personal') {
   const recipient = (ctx.state.accounts || []).find(account => String(account.id) === String(item.recipient_user_id));
   return recipient ? '个人 · ' + recipient.name : '个人关注';
  }
  return '全课题组';
 }
 function tick(){if(Date.now()-lastDraw>60000){draw();return;}document.querySelectorAll('[data-conf-clock]').forEach(node=>node.innerHTML=counter(node.dataset.confClock));}
 async function onClick(event){const button=event.target.closest('button');if(!button)return;if(button.hasAttribute('data-conf-add'))openEditor();else if(button.hasAttribute('data-conf-refresh'))await load(true);else if(button.dataset.confEdit)openEditor(button.dataset.confEdit);else if(button.dataset.confRemove)await remove(button.dataset.confRemove,button);}
 function ensureDialog(){
  if($('#conference-dialog'))return;
  const wrapper=document.createElement('div');wrapper.id='conference-dialogs';wrapper.innerHTML='<dialog id="conference-dialog" class="conference-dialog"><form id="conference-form"><header><h2 id="conference-editor-title">关注会议</h2><button type="button" class="icon-button" data-conf-close aria-label="关闭会议设置">×</button></header><label class="conference-field">日期获取方式<select name="mode"><option value="auto">从公开会议库自动获取</option><option value="manual">手动设置</option></select></label><div id="conference-scope-fields"></div><div id="conference-editor-fields"></div><label class="conference-field">备注<textarea name="note" maxlength="1000" placeholder="例如：计划投稿方向、相关论文或分工"></textarea></label><p class="login-error" id="conference-error" role="alert"></p><footer><button type="button" class="button ghost" data-conf-close>取消</button><button type="submit" class="button primary">保存关注</button></footer></form></dialog>';
  document.body.appendChild(wrapper);wrapper.onclick=event=>{if(event.target.closest('[data-conf-close]'))$('#conference-dialog').close();};$('#conference-form').onsubmit=save;
 }
 function openEditor(id){
  const item=(ctx.state.conference_watches||[]).find(item=>item.id===id),form=$('#conference-form');form.dataset.id=id||'';
  $('#conference-editor-title').textContent=id?'设置会议倒计时':'关注会议';form.elements.mode.value=item?.mode||'auto';form.elements.note.value=item?.note||'';$('#conference-error').textContent='';
  scopeFields(form, item);
  form.elements.mode.onchange=()=>editorFields(item);editorFields(item);$('#conference-dialog').showModal();
 }
 function scopeFields(form, item) {
  const section = $('#conference-scope-fields');
  if (ctx.user.role !== 'teacher') {
   section.innerHTML = '<p class="subtext">可见范围 · 仅自己</p>';
   return;
  }
  const groupNames = [...new Set([...(ctx.state.member_group_options || []), item?.shared_group].filter(Boolean))];
  const accounts = (ctx.state.accounts || []).filter(account => account.active && String(account.id) !== String(ctx.user.id));
  section.innerHTML = `
   <label class="conference-field">可见范围<select name="visibility">
    <option value="group">全课题组</option><option value="subgroup">指定小组</option><option value="personal">指定个人</option>
   </select></label>
   <label class="conference-field" id="conference-group-field">选择小组<select name="shared_group" required>
    <option value="">请选择小组</option>${groupNames.map(group => `<option value="${esc(group)}">${esc(group)}</option>`).join('')}
   </select></label>
   <label class="conference-field" id="conference-person-field">选择个人<select name="recipient_user_id" required>
    <option value="">请选择个人</option><option value="${esc(ctx.user.id)}">自己</option>
    ${accounts.map(account => `<option value="${esc(account.id)}">${esc(account.name)}（${esc(account.username)}）</option>`).join('')}
   </select></label>`;
  const {visibility, shared_group, recipient_user_id} = form.elements;
  visibility.value = item?.visibility || 'group';
  shared_group.value = item?.shared_group || '';
  recipient_user_id.value = String(item?.recipient_user_id || ctx.user.id);
  function update() {
   shared_group.disabled = visibility.value !== 'subgroup';
   recipient_user_id.disabled = visibility.value !== 'personal';
   $('#conference-group-field').style.display = shared_group.disabled ? 'none' : '';
   $('#conference-person-field').style.display = recipient_user_id.disabled ? 'none' : '';
  }
  visibility.onchange = update;
  update();
 }
 function editorFields(item){
  const form=$('#conference-form'),event=item?resolve(item,data).event:{},field=(name,label,value='',type='text',extra='')=>`<label class="conference-field">${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
  if(form.elements.mode.value==='manual'){
   $('#conference-editor-fields').innerHTML=`<div class="form-grid">${field('title','会议名称 *',event.title,'text','required maxlength="150"')}${field('year','会议年份 *',event.year||new Date().getFullYear(),'number','required min="2000" max="2200"')}${field('label','截止类型 *',event.label||'全文投稿截止','text','required maxlength="80"')}${field('original_time','截止日期与时刻 *',(event.original_time||'').replace(' ','T'),'datetime-local','required step="1"')}<label class="conference-field">截止时间所属时区<select name="timezone">${['UTC+8','AoE','UTC','UTC-8','UTC-7','PT'].map(zone=>`<option ${zone===(event.timezone||'UTC+8')?'selected':''}>${zone}</option>`).join('')}</select></label>${field('website','会议官网链接',event.website,'url','maxlength="1500"')}</div><p class="subtext">UTC+8 为北京时间；AoE 为 UTC−12。手动设置的日期由你维护。</p>`;return;
  }
  const years=[...new Set((data.editions||[]).map(edition=>edition.year))].sort((a,b)=>b-a);
  $('#conference-editor-fields').innerHTML=`<div class="form-grid">${field('keyword','搜索会议',event.title||'','search','placeholder="输入 CVPR、MICCAI、BIBM、ICASSP…"')}<label class="conference-field">会议年份<select name="filter_year"><option value="">近期年份</option>${years.map(year=>`<option ${year===event.year?'selected':''}>${year}</option>`).join('')}</select></label></div><label class="conference-field">会议及年份 *<select name="edition" required></select></label><label class="conference-field">投稿轮次 / 日期节点 *<select name="event_id" required></select></label><div id="conference-preview" class="conference-preview" role="status"></div><p class="subtext">选择全文投稿截止即可自动倒计时，也可分别关注摘要、答辩或录用通知。会议日期仅作展示，不使用推算的开幕时刻。</p>`;
  form.elements.keyword.oninput=()=>choices();form.elements.filter_year.onchange=()=>choices();form.elements.edition.onchange=()=>nodes();form.elements.event_id.onchange=preview;
  choices(event.edition_key,item?.event_id);
 }
 function savedAutoWatch(form){return (ctx.state.conference_watches||[]).find(item=>item.id===form.dataset.id&&item.mode==='auto');}
 function choices(selectedEdition,selectedEvent){
  const form=$('#conference-form');if(!form.elements.keyword)return;
  const keyword=form.elements.keyword.value.trim().toLowerCase(),year=form.elements.filter_year.value;
  const editions=(data.editions||[]).filter(edition=>(year?String(edition.year)===year:edition.year>=new Date().getFullYear()-1)&&(!keyword||[edition.title,edition.description,edition.conference_key].join(' ').toLowerCase().includes(keyword))).sort((a,b)=>b.year-a.year||a.title.localeCompare(b.title)).slice(0,150);
  const desired=selectedEdition??form.elements.edition.value,selected=selectedEvent??form.elements.event_id.value;
  const saved=savedAutoWatch(form),hasEdition=editions.some(edition=>edition.id===desired);
  const savedEdition=!hasEdition&&selected&&selected===saved?.event_id?(desired||saved.snapshot?.edition_key||saved.event_id):'';
  form.elements.edition.innerHTML='<option value="">'+(data.editions?.length?'请选择会议和年份':'会议库暂不可用，可切换手动设置')+'</option>'+editions.map(edition=>`<option value="${esc(edition.id)}">${esc(edition.title)} ${edition.year} · ${esc(edition.category)}${edition.rank&&edition.rank!=='N'?' · CCF '+esc(edition.rank):''}</option>`).join('');
  if(savedEdition)form.elements.edition.innerHTML+=`<option value="${esc(savedEdition)}">${esc(saved.snapshot?.title||'已关注会议')} ${esc(saved.snapshot?.year)}（已关注）</option>`;
  if(hasEdition||savedEdition)form.elements.edition.value=desired||savedEdition;
  else if(!selected&&keyword&&editions.length)form.elements.edition.value=editions[0].id;
  nodes(selected);
 }
 function nodes(selected){
  const form=$('#conference-form'),edition=data.editions?.find(edition=>edition.id===form.elements.edition.value),events=edition?.events||[];
  const preferred=selected?events.find(event=>event.id===selected):events.find(event=>event.phase==='deadline'&&Date.parse(event.deadline)>Date.now())||events.find(event=>event.phase==='deadline')||events[0];
  const saved=savedAutoWatch(form),missing=selected&&!preferred&&selected===saved?.event_id;
  form.elements.event_id.innerHTML=`<option value="">${events.length?'请选择投稿轮次或日期节点':'尚无已列出的投稿节点，可手动设置'}</option>`+events.map(event=>`<option value="${esc(event.id)}">${esc(event.label)} · ${esc(event.round_label)} · ${esc(event.original_time)}</option>`).join('');
  if(missing)form.elements.event_id.innerHTML+=`<option value="${esc(selected)}">${esc(saved.snapshot?.label||'已关注节点')} · ${esc(saved.snapshot?.round_label)}（公开数据暂不可用）</option>`;
  form.elements.event_id.value=preferred?.id||(missing?selected:'');preview();
 }
 function preview(){
  const form=$('#conference-form'),id=form.elements.event_id.value,saved=savedAutoWatch(form),current=eventById(data,id);
  const snapshot=!current&&id&&id===saved?.event_id?saved.snapshot:null,event=current||snapshot;
  $('#conference-preview').innerHTML=event?`<strong>${esc(event.title)} ${esc(event.year)} · ${esc(event.label)}</strong><p>北京时间：${beijing(event.deadline)}</p><p>原始时间：${esc(event.original_time)} ${esc(event.timezone||'时区待确认')}</p><small>${esc(event.conference_dates)}${event.place?' · '+esc(event.place):''}</small>${snapshot?'<p class="conference-warning">公开数据中暂未找到此节点，保留已保存的日期。</p>':''}`:'输入会议简称并选择年份；没有收录的会议可以切换为手动设置。';
 }
 async function save(event){
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;$('#conference-error').textContent='';
  try{const body=Object.fromEntries(new FormData(form));await ctx.api('/records/conference_watches'+(form.dataset.id?'/'+form.dataset.id:''),{method:form.dataset.id?'PUT':'POST',body});$('#conference-dialog').close();showExpired=true;await ctx.refresh();ctx.toast('会议已关注，倒计时会自动更新');}
  catch(error){$('#conference-error').textContent=error.message;}finally{button.disabled=false;}
 }
 async function remove(id,button){const item=(ctx.state.conference_watches||[]).find(item=>item.id===id);if(!item?._can_edit||!confirm('确定取消关注这个会议节点吗？'))return;button.disabled=true;try{await ctx.api('/records/conference_watches/'+id,{method:'DELETE'});await ctx.refresh();ctx.toast('已取消关注');}catch(error){ctx.toast(error.message);button.disabled=false;}}
 window.MedAIConferences={render,reset,remaining,resolve,eventById};
})();
