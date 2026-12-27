(function(){
 'use strict';
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 let ctx=null,draft=null,record=null,ticket=0,dialog=null,windowTimer=null,windowClock=null,saving=false;
 const dateAtBeijing=()=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
 function monday(value){const d=new Date(value+'T12:00:00Z');d.setUTCDate(d.getUTCDate()-((d.getUTCDay()+6)%7));return d.toISOString().slice(0,10);}
 function plans(text){return String(text||'').split('\n').filter(v=>v.trim()).map(title=>({title:title.replace(/^\s*(?:[-*•]|\d+[.、)）])\s*/, '').trim()}));}
 function snapshot(report){
  const tasks=report.task_progress||[],done=tasks.filter(t=>t.progress===100).length;
  return tasks.length?`<section class="report-task-snapshot"><header><strong>本周进展 · 逐项任务</strong><span>${done} / ${tasks.length} 项完成</span></header>${report.source_week_start?`<p class="subtext">承接 ${esc(report.source_week_start)} 所在周；已完成任务不再结转。</p>`:''}<div class="rt-table-scroll"><table class="rt-view-table"><thead><tr><th>任务名称</th><th>详细进展</th><th>任务状态</th><th>成果图片</th></tr></thead><tbody>${tasks.map(task=>`<tr><td><strong>${esc(task.title)}</strong><small>${esc(task.source||'结转任务')} · 上期 ${task.previous_progress||0}%</small></td><td>${esc(task.note||'未填写')}</td><td><span class="badge ${task.progress===100?'':'orange'}" data-status="${esc(task.status||(task.progress===100?'已完成':task.progress===0?'未开始':'进行中'))}">${esc(task.status||(task.progress===100?'已完成':task.progress===0?'未开始':'进行中'))}</span>${task.status==='进行中'?`<small>${task.progress}%</small>`:''}</td><td>${task.images?.length?`<div class="rt-row-images">${task.images.map(image=>`<a href="/api/attachments/${encodeURIComponent(image.id)}" target="_blank" rel="noopener" title="${esc(image.filename)}"><img src="/api/attachments/${encodeURIComponent(image.id)}" alt="${esc(image.filename)}" loading="lazy"></a>`).join('')}</div>`:'<span class="subtext">—</span>'}</td></tr>`).join('')}</tbody></table></div></section>`:'';
 }
 function nextView(report){return Array.isArray(report.next_tasks)?report.next_tasks.map(task=>task.title).join('\n'):report.next||'未填写';}
 function nextSnapshot(report){return Array.isArray(report.next_tasks)&&report.next_tasks.length?`<ol class="rt-next-snapshot">${report.next_tasks.map(task=>`<li>${esc(task.title)}</li>`).join('')}</ol>`:`<p>${esc(report.next||'暂无新增任务；未完成任务自动结转')}</p>`;}
 function feedbackHistory(report){const history=report.feedback_history||[];return history.length?`<details class="rt-feedback-history"><summary>批阅记录（${history.length}）</summary><ol>${[...history].reverse().map(entry=>`<li><strong>${esc(({reviewed:'导师批阅',cleared:'清空当前评语',resubmitted:'学生重新提交'})[entry.action]||'批阅记录')}</strong> · ${esc(entry.by||'导师')} · ${esc(entry.at?new Date(entry.at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'')}<p>${esc(entry.comment||'当前没有评语，状态已恢复待批阅')}</p></li>`).join('')}</ol></details>`:'';}
 function scheduleNotice(current){if(!current)return '';return `<div class="rt-window" role="status"><strong>${esc(current.report_year)} 年第 ${esc(current.week)} 周 · ${current.is_open?'提交已开放':current.phase==='closed'?'本期已截止':'提交未开放'}</strong><span>汇报日期：${esc(current.week_start)} — ${esc(current.week_end)}</span><span>提交时间：${esc(current.opens_at.replace('T',' ').slice(0,16))} 至 ${esc(current.closes_at.replace('T',' ').slice(0,16))}（北京时间）</span><small>每周日 10:00 开放，周一 15:00 截止；周次由系统固定，每年首个周一重新记第 1 周。</small></div>`;}
 function watchWindow(current){
  clearInterval(windowTimer);if(!current)return;windowClock={...current,received:performance.now()};
  const update=()=>{if(!dialog?.open||!windowClock)return;const current=windowClock,now=Date.parse(current.server_now)+performance.now()-current.received,open=now>=Date.parse(current.opens_at)&&now<=Date.parse(current.closes_at),same=!record||(record.week_start===current.week_start&&record.week_numbering===current.numbering),permitted=open&&same;
   dialog.querySelector('#rt-window').innerHTML=scheduleNotice({...current,is_open:open,phase:now>Date.parse(current.closes_at)?'closed':'upcoming'});
   if(!(ctx.user.role==='teacher'&&record)&&draft){dialog.querySelector('#rt-submit').disabled=saving||!permitted;dialog.querySelector('#rt-submit').textContent=!same?'历史周报已锁定':!open?(now>Date.parse(current.closes_at)?'本期已截止':'未到提交时间'):record?'保存周报':'提交周报';}
  };update();windowTimer=setInterval(update,1000);
 }
 function reset(){clearInterval(windowTimer);windowTimer=null;windowClock=null;saving=false;ticket++;ctx=null;draft=null;record=null;dialog?.remove();dialog=null;}
 function open(context,item){
  reset();ctx=context;record=item||null;
  dialog=document.createElement('dialog');dialog.className='report-task-dialog';dialog.id='report-task-dialog';
  const member=record?.member_user_id||record?._member_user_id||ctx.user.id;
  const start=record?.week_start||dateAtBeijing();
  dialog.innerHTML=`<form id="report-task-form"><header><div><small>WEEKLY PROGRESS</small><h2>${record?(ctx.user.role==='teacher'?'批阅周报':'编辑周报'):'填写本周周报'}</h2></div><button type="button" class="icon-button" data-rt-close aria-label="关闭周报填写">×</button></header><input type="hidden" name="member_user_id" value="${member}"><input type="hidden" name="week_start" value="${esc(start)}"><div id="rt-window"></div><p class="rt-source" role="status">正在读取该账号的上期任务…</p><div id="rt-fields"></div><p class="login-error" id="rt-error" role="alert"></p><footer><button class="button" type="button" data-rt-close>取消</button><button class="button primary" type="submit" id="rt-submit" disabled>提交周报</button></footer></form>`;
  document.body.append(dialog);dialog.showModal();dialog.addEventListener('close',()=>clearInterval(windowTimer));
  dialog.querySelectorAll('[data-rt-close]').forEach(b=>b.onclick=()=>{ticket++;clearInterval(windowTimer);dialog.close()});


  dialog.querySelector('form').onsubmit=save;
  if(record){
   let period=record.week_start;
   if(!period){const year=Number(record.report_year||String(record.created_at||dateAtBeijing()).slice(0,4)),w=Number(record.week);const jan4=monday(`${year}-01-04`);const day=new Date(jan4+'T12:00:00Z');day.setUTCDate(day.getUTCDate()+7*((w>=1&&w<=53?w:1)-1));period=day.toISOString().slice(0,10);}
   draft={...record,week_start:period,member_user_id:member,task_progress:record.task_progress||[],next_tasks:Array.isArray(record.next_tasks)?record.next_tasks:plans(record.next),submission_window:ctx.state.report_schedule};
   dialog.querySelector('[name="week_start"]').value=period;
   if(ctx.user.role==='teacher')drawFields();
   else{const token=ticket;ctx.api('/reports/draft').then(result=>{if(token!==ticket||!dialog.open)return;draft.submission_window=result.submission_window;drawFields();}).catch(error=>{if(token===ticket&&dialog.open)dialog.querySelector('#rt-error').textContent=error.message;});}
  }else load();
 }
 async function load(){
  const token=++ticket,form=dialog.querySelector('form');draft=null;dialog.querySelector('#rt-submit').disabled=true;dialog.querySelector('#rt-fields').innerHTML='';dialog.querySelector('#rt-error').textContent='';dialog.querySelector('.rt-source').textContent='正在读取上期任务…';
  try{
   const start=form.elements.week_start.value;if(!start)throw new Error('请选择汇报周');
   const result=await ctx.api('/reports/draft');
   if(token!==ticket||!dialog.open)return;
   watchWindow(result.submission_window);
   if(result.existing_id){
    dialog.querySelector('.rt-source').innerHTML=`该账号这周已有周报。<button class="link-button" type="button" data-rt-existing>编辑已有周报</button>`;
    dialog.querySelector('[data-rt-existing]').onclick=()=>{const existing=ctx.state.reports.find(r=>r.id===result.existing_id);if(existing)open(ctx,existing);else dialog.querySelector('#rt-error').textContent='请刷新页面后编辑该周周报';};return;
   }
   draft=result;drawFields();
  }catch(error){if(token===ticket)dialog.querySelector('#rt-error').textContent=error.message;}
 }
 function reviewFields(record){if(ctx.user.role!=='teacher'||!record)return '';return `<div class="form-grid rt-full"><div class="rt-review-summary full"><span>批阅状态：<strong id="rt-review-state" class="status-label" data-status="${String(record?.comment||'').trim()?'已批阅':'待批阅'}">${String(record?.comment||'').trim()?'已批阅':'待批阅'}</strong></span><span>批阅时间：${record?.feedback_published_at?esc(new Date(record.feedback_published_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'})):'保存评语时自动记录'}</span></div>${ctx.fieldHtml({key:'deadline',label:'修改截止日期（选填）',type:'date'},record?.deadline)}${ctx.fieldHtml({key:'comment',label:'导师评语',type:'textarea',full:true},record?.comment)}<label class="rt-revision-option full"><input name="revision_requested" type="checkbox" ${String(record?.comment||'').trim()?'':'disabled'} ${record?.revision_requested||record?.status==='需修改'?'checked':''}>要求学生修改后重新提交</label><p class="subtext full">保存了评语即自动标记已批阅；没有评语则为待批阅。批阅时间自动保存，修改评语时自动更新。</p></div>`;}
 function bindReview(d){const comment=d.querySelector('[name=comment]');if(!comment)return;comment.oninput=()=>{const reviewed=Boolean(comment.value.trim());d.querySelector('#rt-review-state').dataset.status=reviewed?'已批阅':'待批阅';d.querySelector('#rt-review-state').textContent=reviewed?'已批阅（保存后生效）':'待批阅（保存后生效）';const revision=d.querySelector('[name=revision_requested]');revision.disabled=!reviewed;if(!reviewed)revision.checked=false;};}
 function drawFields(){
  const d=dialog,teacher=ctx.user.role==='teacher';
  d.querySelector('[name=week_start]').value=draft.week_start;

  d.querySelector('#rt-submit').disabled=false;d.querySelector('#rt-submit').textContent=record?'保存周报':'提交周报';
  d.querySelector('.rt-source').textContent=`汇报人：${ctx.user.name} · ${draft.report_year||new Date(draft.week_start).getFullYear()} 年第 ${draft.week} 周 · ${draft.week_start} 所在周${draft.source_week_start?`，任务来自 ${draft.source_week_start} 所在周${draft.gap?'（中间有周报空档，继续跟进最近一期未完成任务）':''}`:'；首次汇报或没有可结转的历史任务'}`;
  if(teacher&&record){

   d.querySelector('.rt-source').textContent=`汇报人：${record.member||'未填写'} · ${record.report_year?record.report_year+' 年 ':''}第 ${record.week} 周${record.week_start?' · '+record.week_start:''}${record.submitted_at||record.created_at?' · 提交时间：'+new Date(record.submitted_at||record.created_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):''}`;
   d.querySelector('#rt-submit').textContent='保存评语';
   d.querySelector('#rt-fields').innerHTML=`${snapshot(record)||`<section class="rt-section"><h3>本周进展</h3><p class="rt-read-text">${esc(record.summary||'未填写')}</p></section>`}<section class="rt-section"><h3>下周计划</h3>${nextSnapshot(record)}</section><section class="rt-section"><h3>存在问题与沟通事项</h3><p class="rt-read-text">${esc(record.blocker||'无')}</p></section>${record.attachments?.length?`<section class="rt-section"><h3>其他附件</h3><div class="attachment-list">${record.attachments.map(file=>`<a href="/api/attachments/${encodeURIComponent(file.id)}" target="_blank" rel="noopener">${esc(file.filename)}</a>`).join('')}</div></section>`:''}${reviewFields(record)}`;
   bindReview(d);return;
  }
  d.querySelector('#rt-fields').innerHTML=`<section class="rt-section"><h3><span>*</span> 本周进展（请逐项填写）</h3><p class="rt-help">填写任务名称、详细进展和任务状态。上期未完成任务自动带入；“已完成”任务必须在右侧上传对应成果图片。</p><div class="rt-table-scroll"><table class="rt-edit-table"><thead><tr><th class="rt-number-col">序号</th><th>任务名称</th><th>详细进展</th><th class="rt-status-col">任务状态</th><th class="rt-image-col">成果图片</th><th class="rt-remove-col"></th></tr></thead><tbody id="rt-current-rows"></tbody></table></div><button class="button rt-add-row" type="button" data-rt-current-add>＋ 添加一行</button></section>
   <section class="rt-section"><h3>下周计划（请逐项填写）</h3><p class="rt-help">未完成任务会自动结转，下面只填写下周新增任务。</p><div class="rt-table-scroll"><table class="rt-edit-table rt-next-table"><thead><tr><th class="rt-number-col">序号</th><th>下周任务名称</th><th class="rt-remove-col"></th></tr></thead><tbody id="rt-next-list"></tbody></table></div><button class="button rt-add-row" type="button" data-rt-add>＋ 添加一行</button></section>
   <label class="field rt-full">存在问题与沟通事项<textarea name="blocker" placeholder="填写需要沟通的问题或困难">${esc(record?.blocker||'')}</textarea></label><label class="field rt-full">补充说明（选填）<textarea name="summary" maxlength="6000" placeholder="其他需要说明的研究进展">${esc(record?.summary||'')}</textarea></label>
   <details class="rt-extra-attachments"><summary>其他附件（PDF / Word 等，不能代替成果图片）</summary>${ctx.fieldHtml({key:'attachments',label:'其他附件',type:'file',full:true},record?.attachments)}</details>`;

  watchWindow(draft.submission_window);
  const current=d.querySelector('#rt-current-rows'),list=d.querySelector('#rt-next-list');let uid=0;
  function renumber(){[...current.children].forEach((row,i)=>{row.querySelector('.rt-row-number').textContent=i+1;row.proof.querySelector('.rt-proof-title').textContent=`任务 ${i+1}：${row.querySelector('.rt-title').value||'请先填写任务名称'}`;row.proof.querySelector('[type=file]').setAttribute('aria-label',`任务 ${i+1} 成果图片`)});[...list.children].forEach((row,i)=>row.querySelector('.rt-row-number').textContent=i+1);}
  function addCurrent(task={}){
   const row=document.createElement('tr');row.reportTask=task;row.className='rt-current-row';
   const status=record?(task.status||(task.progress===100?'已完成':task.progress===0?'未开始':'进行中')):'';
   row.innerHTML=`<td class="rt-row-number"></td><td><input class="rt-title" type="text" maxlength="500" required value="${esc(task.title||'')}" ${task.id?'readonly':''} aria-label="本周进展任务名称" placeholder="请输入任务名称">${task.id?`<small>${esc(task.source||'历史任务')} · 上期 ${task.previous_progress||0}%</small>`:''}</td><td><textarea class="rt-note" maxlength="2000" aria-label="详细进展" placeholder="说明本周完成了什么、实验结果等">${esc(record?task.note||'':'')}</textarea></td><td><select class="rt-status" data-status="${esc(status)}" data-status-select required aria-label="任务状态"><option value="">请选择状态</option>${['未开始','进行中','已完成'].map(v=>`<option ${status===v?'selected':''}>${v}</option>`).join('')}</select><label class="rt-progress-label" ${status==='进行中'?'':'hidden'}>完成度 <input class="rt-progress" type="number" min="1" max="99" step="1" value="${record&&task.progress>0&&task.progress<100?task.progress:task.previous_progress>0&&task.previous_progress<100?task.previous_progress:''}" aria-label="进行中任务完成度"> %</label></td><td class="rt-image-cell"></td><td>${task.id?'':`<button class="icon-button" type="button" data-rt-remove-row aria-label="删除本周这一行">×</button>`}</td>`;
   const proof=document.createElement('div');proof.className='rt-proof';proof.id='rt-proof-'+(++uid);row.proof=proof;
   let images=record&&Array.isArray(task.images)?task.images:[];
   proof.innerHTML=`<header><strong class="rt-proof-title"></strong><span class="rt-proof-required"></span></header><div class="rt-existing-images"></div><input type="hidden" name="attachments" value="${esc(JSON.stringify(images))}"><label class="rt-upload-zone"><span>＋ 添加图片</span><small>拖入或选择文件</small><input type="file" name="attachments_files" accept="image/png,image/jpeg,image/gif,image/webp" multiple aria-label="任务成果图片"></label><div class="rt-pending-images"></div>`;
   function sync(){row.querySelector('.rt-status').dataset.status=row.querySelector('.rt-status').value;const completed=row.querySelector('.rt-status').value==='已完成',ongoing=row.querySelector('.rt-status').value==='进行中';row.querySelector('.rt-progress-label').hidden=!ongoing;row.querySelector('.rt-progress').required=ongoing;proof.querySelector('.rt-proof-required').textContent=completed?'* 必须配图':'选填';proof.classList.toggle('required',completed);proof.querySelector('[type=file]').required=completed&&!images.length;}
   function showImages(){proof.querySelector('[name=attachments]').value=JSON.stringify(images);proof.querySelector('.rt-existing-images').innerHTML=images.map((img,i)=>`<div><a href="/api/attachments/${encodeURIComponent(img.id)}" target="_blank" rel="noopener"><img src="/api/attachments/${encodeURIComponent(img.id)}" alt="${esc(img.filename)}"><span>${esc(img.filename)}</span></a><button type="button" class="icon-button" data-remove-image="${i}" aria-label="移除这张成果图片">×</button></div>`).join('');proof.querySelectorAll('[data-remove-image]').forEach(b=>b.onclick=()=>{images=images.filter((_,i)=>i!==Number(b.dataset.removeImage));showImages();sync()});}
   const input=proof.querySelector('[type=file]'),zone=proof.querySelector('.rt-upload-zone');let pending=[];
   function updateFiles(){
    const transfer=new DataTransfer();pending.forEach(file=>transfer.items.add(file));input.files=transfer.files;
    const previews=proof.querySelector('.rt-pending-images');
    previews.replaceChildren();
    pending.forEach((file,i)=>{
     const container=document.createElement('div'),preview=document.createElement('canvas');
     const caption=document.createElement('span'),remove=document.createElement('button');
     caption.textContent=file.name;preview.setAttribute('role','img');preview.setAttribute('aria-label',file.name);
     remove.type='button';remove.className='icon-button';remove.dataset.removePending=String(i);
     remove.setAttribute('aria-label','移除待上传图片');remove.textContent='×';
     remove.onclick=()=>{pending.splice(i,1);updateFiles();};
     container.append(preview,caption,remove);previews.append(container);
     if(typeof createImageBitmap!=='function'){preview.hidden=true;return;}
     createImageBitmap(file).then(bitmap=>{
      try{
       if(!preview.isConnected)return;
       const scale=Math.min(240/bitmap.width,160/bitmap.height,1);
       preview.width=Math.max(1,Math.round(bitmap.width*scale));preview.height=Math.max(1,Math.round(bitmap.height*scale));
       preview.getContext('2d').drawImage(bitmap,0,0,preview.width,preview.height);
      }finally{bitmap.close();}
     }).catch(()=>{preview.hidden=true;});
    });
    zone.querySelector('small').textContent=pending.length?pending.length+' 张待上传':'拖入或选择文件';
   }
   function acceptFiles(files){try{const added=[...files];validateImageFiles(added);const next=[...pending];added.forEach(file=>{if(!next.some(old=>old.name===file.name&&old.size===file.size&&old.lastModified===file.lastModified))next.push(file)});if(images.length+next.length>10)throw new Error('每项任务最多上传 10 张图片');pending=next;updateFiles();d.querySelector('#rt-error').textContent='';}catch(error){updateFiles();d.querySelector('#rt-error').textContent=error.message;}}
   input.onchange=e=>acceptFiles(e.target.files);
   zone.addEventListener('dragover',e=>{e.preventDefault();e.stopPropagation();zone.classList.add('drag-over');if(e.dataTransfer)e.dataTransfer.dropEffect='copy'});
   zone.addEventListener('dragleave',e=>{if(!zone.contains(e.relatedTarget))zone.classList.remove('drag-over')});
   zone.addEventListener('drop',e=>{e.preventDefault();e.stopPropagation();zone.classList.remove('drag-over');acceptFiles(e.dataTransfer?.files||[])});
   row.querySelector('.rt-status').onchange=sync;row.querySelector('.rt-title').oninput=renumber;
   row.querySelector('[data-rt-remove-row]')?.addEventListener('click',()=>{row.remove();renumber()});
   row.querySelector('.rt-image-cell').append(proof);current.append(row);showImages();sync();renumber();
  }
  (draft.task_progress||[]).forEach(addCurrent);if(!current.children.length)addCurrent();
  d.querySelector('[data-rt-current-add]').onclick=()=>addCurrent();
  function addNext(task={}){const row=document.createElement('tr');row.className='rt-next-row';row.dataset.id=task.id||'';row.innerHTML=`<td class="rt-row-number"></td><td><input type="text" maxlength="500" value="${esc(task.title||'')}" placeholder="请输入下周任务名称" aria-label="下周任务名称"></td><td><button type="button" class="icon-button" aria-label="删除下周这一行">×</button></td>`;row.querySelector('button').onclick=()=>{row.remove();renumber()};list.append(row);renumber();}
  (draft.next_tasks||[]).forEach(addNext);if(!list.children.length)addNext();d.querySelector('[data-rt-add]').onclick=()=>addNext();
 }
 async function save(e){
  e.preventDefault();if(!draft)return;const form=e.currentTarget,currentDialog=dialog,context=ctx,currentDraft=draft,currentRecord=record,b=dialog.querySelector('#rt-submit');saving=true;b.disabled=true;currentDialog.querySelector('#rt-error').textContent='';
  try{
   if(context.user.role==='teacher'&&currentRecord){
    await context.api('/records/reports/'+encodeURIComponent(currentRecord.id),{method:'PUT',body:{comment:form.elements.comment.value,deadline:form.elements.deadline.value,revision_requested:form.elements.revision_requested.checked}});
    clearInterval(windowTimer);currentDialog.close();await context.refresh();context.toast('评语已保存，批阅状态和时间已自动更新');return;
   }
   const rows=[...form.querySelectorAll('.rt-current-row')];if(!rows.length)throw new Error('请至少添加一行本周进展');
   const task_progress=[];
   for(const row of rows){
    const status=row.querySelector('.rt-status').value;
    const images=await context.collectAttachments(row.proof);
    if(images.some(image=>!/^image\//.test(image.mime_type)))throw new Error('成果截图只能上传图片');
    if(status==='已完成'&&!images.length)throw new Error('已完成任务必须上传成果图片');
    task_progress.push({id:row.reportTask.id||'',title:row.querySelector('.rt-title').value,note:row.querySelector('.rt-note').value,status,progress:status==='已完成'?100:status==='未开始'?0:Number(row.querySelector('.rt-progress').value),images});
   }
   const body={week_start:currentDraft.week_start,member_user_id:currentDraft.member_user_id,source_version:currentDraft.source_version,summary:form.elements.summary.value,blocker:form.elements.blocker.value,task_progress,
    next_tasks:[...form.querySelectorAll('.rt-next-row')].map(row=>({id:row.dataset.id,title:row.querySelector('input').value.trim()})).filter(task=>task.title),attachments:await context.collectAttachments(form.querySelector('.rt-extra-attachments'))};

   await context.api('/records/reports'+(currentRecord?'/'+encodeURIComponent(currentRecord.id):''),{method:currentRecord?'PUT':'POST',body});
   clearInterval(windowTimer);currentDialog.close();await context.refresh();context.toast(currentRecord?'周报已更新':'周报已提交，下周会自动结转未完成任务');
  }catch(error){currentDialog.querySelector('#rt-error').textContent=error.message;}finally{saving=false;b.disabled=false;if(currentDialog.open&&windowClock)watchWindow({...windowClock,server_now:new Date(Date.parse(windowClock.server_now)+performance.now()-windowClock.received).toISOString()});}
 }
 function validateImageFiles(files){for(const file of files){if(!/\.(png|jpe?g|gif|webp)$/i.test(file.name)||file.type&&!['image/png','image/jpeg','image/gif','image/webp'].includes(file.type))throw new Error('只能选择 PNG、JPG、GIF 或 WebP 图片');if(file.size<=0||file.size>25*1024*1024)throw new Error('每张图片需为非空文件且不超过 25 MB');}return true;}
 window.MedAIReportTasks={open,reset,snapshot,nextView,nextSnapshot,feedbackHistory,plans,monday,validateImageFiles,scheduleNotice};
})();
