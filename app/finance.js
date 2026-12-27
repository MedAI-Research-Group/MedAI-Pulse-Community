(function(){
 'use strict';
 const $=selector=>document.querySelector(selector);
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const money=cents=>cents===null||cents===undefined?'待确认':new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY'}).format(cents/100);
 const unique=values=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const categories=['差旅费','会议费','论文版面费','设备采购','实验耗材','软件服务','其他'];
 let pendingFocus='';
 const labels={deadline:'材料办理截止日期',title:'报销内容',applicants:'报销人员',payee:'报销到账人员',handler:'经办人',category:'费用类别',project:'项目 / 经费来源',voucher:'报销单号',materials:'材料情况',note:'备注',status:'办理状态',initiated_at:'发起日期',submitted_at:'提交日期',received_at:'实际到账日期',amount_cents:'申请金额',received_cents:'实际到账金额'};
 let ctx=null,items=[],statuses=[],loaded=false,identity='',generation=0,loading=false;
 const selection={status:'',category:'',handler:'',payee:'',from:'',to:''};
 const permitted=user=>(user?.roles||[]).includes('finance');
 function selectItems(records,filters,query=''){
  const search=query.trim().toLocaleLowerCase();
  return records.filter(item=>(!filters.status||item.status===filters.status)&&(!filters.category||item.category===filters.category)
   &&(!filters.handler||item.handler===filters.handler)&&(!filters.payee||item.payee===filters.payee)
   &&(!filters.from||item.initiated_at>=filters.from)&&(!filters.to||item.initiated_at<=filters.to)
   &&(!search||Object.keys(labels).some(key=>String(item[key]??'').toLocaleLowerCase().includes(search))));
 }
 function summarize(records){
  return records.reduce((sum,item)=>{
   if(item.status!=='已取消'){sum.applied+=item.amount_cents??0;if(item.amount_cents===null)sum.unknown++;}
   if(item.status==='已到账')sum.received+=item.received_cents??0;
   if(['已提交','审核中','待到账'].includes(item.status))sum.pending+=item.amount_cents??0;
   if(item.status==='退回补充')sum.returned++;
   return sum;
  },{applied:0,received:0,pending:0,unknown:0,returned:0});
 }
 function reset(){
  generation++;pendingFocus='';ctx=null;items=[];statuses=[];loaded=false;loading=false;identity='';
  Object.keys(selection).forEach(key=>selection[key]='');
  $('#finance-dialog')?.close();$('#finance-detail')?.close();$('#finance-dialogs')?.remove();
 }
 function render(context){
  if(!permitted(context.user)){reset();return;}
  const key=context.user.group_id+':'+context.user.id;
  if(identity!==key){reset();identity=key;}
  ctx=context;ensureDialogs();
  if(loaded)draw();else if(!loading)load();
 }
 async function load(){
  if(!ctx||loading)return;
  loading=true;const ticket=++generation,context=ctx;
  $('#page').innerHTML='<section class="panel finance-loading" role="status">正在加载报销台账…</section>';
  try{
   const result=await context.api('/finance');
   if(ticket!==generation||!permitted(ctx?.user))return;
   items=result.items;statuses=result.statuses;loaded=true;
   if(context.isActive())draw();
  }catch(error){
   if(ticket!==generation)return;
   if(error.status===403){reset();await context.refresh();context.toast(error.message);return;}
   if(context.isActive()){$('#page').innerHTML=`<section class="panel finance-loading"><p role="alert">${esc(error.message)}</p><button class="button" data-finance-retry>重新加载</button></section>`;$('[data-finance-retry]').onclick=()=>load();}
  }finally{if(ticket===generation)loading=false;}
 }
 const options=(values,selected,label)=>`<option value="">${label}</option>${values.map(value=>`<option value="${esc(value)}" ${value===selected?'selected':''}>${esc(value)}</option>`).join('')}`;
 function draw(){
  if(!ctx?.isActive())return;
  const shown=selectItems(items,selection,ctx.query),sum=summarize(shown);
  $('#page').innerHTML=`<div class="finance-heading"><div><p class="eyebrow">REIMBURSEMENT LEDGER</p><p>从材料准备到款项到账，跟进每一笔报销。</p></div><div class="toolbar-group"><button class="button" data-finance-refresh>刷新台账</button><button class="button" data-finance-export ${shown.length?'':'disabled'}>导出当前结果</button><button class="button primary" data-finance-new>＋ 新增报销</button></div></div>
   <div class="finance-stats"><article><span>申请总额</span><strong>${money(sum.applied)}</strong><small>当前筛选范围 · 不含已取消${sum.unknown?' · '+sum.unknown+' 笔金额待确认':''}</small></article><article><span>已到账金额</span><strong class="finance-paid">${money(sum.received)}</strong><small>按实际到账金额统计</small></article><article><span>待到账金额</span><strong>${money(sum.pending)}</strong><small>已提交、审核中及待到账</small></article><article><span>退回待补充</span><strong>${sum.returned}<small> 笔</small></strong><small>补齐材料后可再次提交</small></article></div>
   <section class="panel finance-filters" aria-label="报销筛选"><label>办理状态<select data-finance-filter="status">${options(statuses,selection.status,'全部状态')}</select></label><label>费用类别<select data-finance-filter="category">${options(unique(items.map(item=>item.category)),selection.category,'全部类别')}</select></label><label>经办人<select data-finance-filter="handler">${options(unique(items.map(item=>item.handler)),selection.handler,'全部经办人')}</select></label><label>到账人员<select data-finance-filter="payee">${options(unique(items.map(item=>item.payee)),selection.payee,'全部到账人员')}</select></label><label>发起日期从<input type="date" data-finance-filter="from" value="${esc(selection.from)}"></label><label>至<input type="date" data-finance-filter="to" value="${esc(selection.to)}"></label><button class="button ghost" data-finance-reset>清空筛选</button></section>
   <p class="finance-count" role="status">显示 ${shown.length} / ${items.length} 笔报销${selection.from&&selection.to&&selection.from>selection.to?' · 起始日期晚于结束日期，请调整筛选':''}</p>
   ${shown.length?`<div class="panel table-panel"><div class="table-scroll"><table class="data-table finance-table"><thead><tr><th>序号</th><th>报销内容 / 类别</th><th>人员 / 经办人</th><th>发起 / 提交日期</th><th>到账人员</th><th>申请 / 到账金额</th><th>状态 / 是否到账</th><th>实际到账日期</th><th>操作</th></tr></thead><tbody>${shown.map((item,index)=>`<tr><td>${index+1}</td><td><button class="link-button finance-title" data-finance-detail="${esc(item.id)}">${esc(item.title)}</button><small>${esc(item.category||'未分类')}${item.project?' · '+esc(item.project):''}</small></td><td>${esc(item.applicants||'人员待补充')}<small>经办：${esc(item.handler)}</small></td><td>${esc(item.initiated_at)}<small>提交：${esc(item.submitted_at||'未提交')}</small></td><td>${esc(item.payee||'待补充')}</td><td><strong>${money(item.amount_cents)}</strong><small>到账：${item.status==='已到账'?money(item.received_cents):'—'}</small></td><td><span class="badge ${item.status==='已到账'?'green':item.status==='退回补充'?'orange':''}" data-status="${esc(item.status)}">${esc(item.status)}</span><small>${item.status==='已到账'?'已到账':'未到账'}</small></td><td>${esc(item.received_at||'—')}</td><td><div class="finance-actions"><button class="link-button" data-finance-edit="${esc(item.id)}">编辑</button><button class="link-button finance-delete" data-finance-delete="${esc(item.id)}">删除</button></div></td></tr>`).join('')}</tbody></table></div></div>`:`<section class="panel finance-empty"><h2>${items.length?'没有符合条件的报销':'还没有报销记录'}</h2><p>${items.length?'调整筛选条件后查看，或清空筛选。':'登记报销内容、人员和发起日期，后续逐步补充提交及到账信息。'}</p><button class="button primary" ${items.length?'data-finance-reset':'data-finance-new'}>${items.length?'清空筛选':'＋ 新增报销'}</button></section>`}`;
  if(pendingFocus){const id=pendingFocus;pendingFocus='';openDetail(id);}
  $('#page').onclick=onClick;
  $('#page').onchange=event=>{const key=event.target.dataset.financeFilter;if(key){selection[key]=event.target.value;draw();}};
 }
 async function onClick(event){
  const button=event.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-finance-new'))openEditor();
  else if(button.dataset.financeEdit)openEditor(button.dataset.financeEdit);
  else if(button.dataset.financeDetail)openDetail(button.dataset.financeDetail);
  else if(button.dataset.financeDelete)await remove(button.dataset.financeDelete,button);
  else if(button.hasAttribute('data-finance-reset')){Object.keys(selection).forEach(key=>selection[key]='');draw();}
  else if(button.hasAttribute('data-finance-refresh')){await ctx.refresh();if(ctx)await load();}
  else if(button.hasAttribute('data-finance-export'))await exportItems(button);
 }
 function ensureDialogs(){
  if($('#finance-dialog'))return;
  const wrapper=document.createElement('div');wrapper.id='finance-dialogs';
  wrapper.innerHTML='<dialog id="finance-dialog" class="finance-dialog"><form id="finance-form"><header><div><small>REIMBURSEMENT</small><h2 id="finance-form-title">新增报销</h2></div><button type="button" class="icon-button" data-finance-close="finance-dialog" aria-label="关闭报销编辑">×</button></header><div id="finance-fields" class="form-grid"></div><p class="login-error" id="finance-error" role="alert"></p><footer><button type="button" class="button ghost" data-finance-close="finance-dialog">取消</button><button type="submit" class="button primary">保存报销</button></footer></form></dialog><dialog id="finance-detail" class="finance-dialog"><div id="finance-detail-body"></div></dialog>';
  document.body.appendChild(wrapper);
  wrapper.onclick=event=>{const button=event.target.closest('[data-finance-close]');if(button)$('#'+button.dataset.financeClose).close();};
  $('#finance-form').onsubmit=save;
 }
 function field(name,label,value='',type='text',required=false,extra=''){
  return `<label class="finance-field ${type==='textarea'?'full':''}"><span>${label}${required?' *':''}</span>${type==='textarea'?`<textarea name="${name}" ${extra}>${esc(value)}</textarea>`:`<input name="${name}" type="${type}" value="${esc(value)}" ${required?'required':''} ${extra}>`}</label>`;
 }
 function openEditor(id){
  const item=items.find(item=>item.id===id)||{},form=$('#finance-form');
  form.dataset.id=item.id||'';form.dataset.version=item.version||'';
  $('#finance-form-title').textContent=id?'编辑报销记录':'新增报销';$('#finance-error').textContent='';
  const localDate=new Date(),today=`${localDate.getFullYear()}-${String(localDate.getMonth()+1).padStart(2,'0')}-${String(localDate.getDate()).padStart(2,'0')}`;
  $('#finance-fields').innerHTML=`${field('title','报销内容',item.title,'text',true,'maxlength="300"')}${field('category','费用类别',item.category,'text',false,'list="finance-categories" maxlength="60"')}<datalist id="finance-categories">${unique([...categories,...items.map(item=>item.category)]).map(category=>`<option value="${esc(category)}"></option>`).join('')}</datalist>${field('applicants','报销人员',item.applicants,'text',false,'maxlength="300" placeholder="多人可用逗号分隔"')}${field('handler','经办人',item.handler||ctx.user.name,'text',true,'maxlength="100"')}${field('payee','报销到账人员',item.payee,'text',false,'maxlength="100"')}${field('project','所属项目 / 经费来源',item.project,'text',false,'maxlength="200"')}${field('initiated_at','发起日期',item.initiated_at||today,'date',true)}${field('submitted_at','报销提交日期',item.submitted_at,'date')}${field('deadline','材料办理截止日期',item.deadline,'date')}${field('amount','申请金额（元）',item.amount_cents==null?'':(item.amount_cents/100).toFixed(2),'number',false,'min="0.01" max="9999999999.99" step="0.01" placeholder="尚未确认可留空"')}<label class="finance-field"><span>办理状态 *</span><select name="status" data-status="${esc(item.status||'材料准备')}" data-status-select>${statuses.map(status=>`<option ${status===(item.status||'材料准备')?'selected':''}>${status}</option>`).join('')}</select></label>${field('received_at','实际到账日期',item.received_at,'date')}${field('received_amount','实际到账金额（元）',item.received_cents==null?'':(item.received_cents/100).toFixed(2),'number',false,'min="0.01" max="9999999999.99" step="0.01"')}${field('voucher','报销单号',item.voucher,'text',false,'maxlength="100"')}${field('materials','材料情况',item.materials,'textarea',false,'maxlength="2000" placeholder="已收齐的材料、缺少的发票或审批材料"')}${field('note','备注 / 退回原因',item.note,'textarea',false,'maxlength="3000"')}<p class="subtext full">提交后需填写提交日期和申请金额；已到账时请补充到账人员、日期及实际金额。“是否到账”由办理状态自动显示。</p>`;
  $('#finance-dialog').showModal();
 }
 async function fail(error,context){
  if(error.status===403){reset();await context.refresh();context.toast(error.message);return true;}
  return false;
 }
 async function save(event){
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]'),context=ctx;
  button.disabled=true;$('#finance-error').textContent='';
  try{
   const body=Object.fromEntries(new FormData(form));if(form.dataset.id)body.version=Number(form.dataset.version);
   await context.api('/finance'+(form.dataset.id?'/'+form.dataset.id:''),{method:form.dataset.id?'PUT':'POST',body});
   $('#finance-dialog').close();await load();context.toast('报销记录已保存');
  }catch(error){if(!await fail(error,context)&&$('#finance-error'))$('#finance-error').textContent=error.message;}
  finally{button.disabled=false;}
 }
 async function remove(id,button){
  const item=items.find(item=>item.id===id),context=ctx;
  if(!item||!confirm(`确定删除报销“${item.title}”吗？删除后无法在页面恢复。`))return;
  button.disabled=true;
  try{await context.api('/finance/'+id,{method:'DELETE',body:{version:item.version}});await load();context.toast('报销记录已删除');}
  catch(error){if(!await fail(error,context))context.toast(error.message);}
  finally{button.disabled=false;}
 }
 function openDetail(id){
  const item=items.find(item=>item.id===id);if(!item)return;
  const value=(key,value)=>key.endsWith('_cents')?money(value):String(value??'—');
  $('#finance-detail-body').innerHTML=`<header><h2>${esc(item.title)}</h2><button class="icon-button" data-finance-close="finance-detail" aria-label="关闭报销详情">×</button></header><dl class="finance-info">${Object.entries(labels).filter(([key])=>key!=='title').map(([key,label])=>`<div><dt>${label}</dt><dd>${esc(value(key,item[key])||'—')}</dd></div>`).join('')}</dl><h3>办理记录</h3><ol class="finance-history">${[...item.history].reverse().map(entry=>`<li><strong>${esc(entry.action)}</strong><small>${esc(new Date(entry.at).toLocaleString('zh-CN'))} · ${esc(entry.by)}</small>${Object.entries(entry.changes).map(([key,change])=>`<p>${esc(labels[key]||key)}：${esc(value(key,change.before))} → ${esc(value(key,change.after))}</p>`).join('')}</li>`).join('')}</ol>`;
  $('#finance-detail').showModal();
 }
 function csv(records){
  const keys=Object.keys(labels),escape=value=>{const raw=String(value??'');return '"'+(/^(?:\s*[=+@\-]|[\t\r\n])/.test(raw)?"'"+raw:raw).replace(/"/g,'""')+'"';};
  return '\ufeff'+[keys.map(key=>labels[key]+(key.endsWith('_cents')?'（元）':'')),...records.map(item=>keys.map(key=>key.endsWith('_cents')?(item[key]==null?'':(item[key]/100).toFixed(2)):item[key]))].map(row=>row.map(escape).join(',')).join('\r\n');
 }
 async function exportItems(button){
  const context=ctx;button.disabled=true;
  try{
   // Re-check access on the server rather than exporting a stale authorized snapshot.
   const result=await context.api('/finance');
   if(ctx!==context||!context.isActive())return;
   items=result.items;
   const content=csv(selectItems(items,selection,context.query));
   const url=URL.createObjectURL(new Blob([content],{type:'text/csv;charset=utf-8'})),link=document.createElement('a');
   link.href=url;link.download='MedAI报销台账.csv';link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);draw();
  }catch(error){if(!await fail(error,context))context.toast(error.message);}
  finally{button.disabled=false;}
 }
 window.MedAIFinance={render,reset,selectItems,summarize,csv,focusRecord(id){if(loaded)openDetail(id);else pendingFocus=id;}};
})();
