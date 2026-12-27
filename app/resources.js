(function(){
 'use strict';
 const $=selector=>document.querySelector(selector);
 const esc=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
 const unique=values=>[...new Set(values.filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-CN'));
 const categories=['文献资料','课件与讲义','代码与工具','数据资料','实验流程','模板与文档','其他'];
 let ctx=null,identity='',selection={project:'',category:'',visibility:'',favorites:false};
 const projectId=(item,projects)=>projects.some(project=>project.id===item.resource_project_id)?item.resource_project_id:'';
 function selectItems(items,projects,filters,query=''){
  const search=query.trim().toLocaleLowerCase();
  return items.filter(item=>(!filters.project||(filters.project==='ungrouped'?!projectId(item,projects):projectId(item,projects)===filters.project))
   &&(!filters.category||item.category===filters.category)&&(!filters.visibility||(item.visibility||'group')===filters.visibility)&&(!filters.favorites||item._favorited)
   &&(!search||[item.title,item.summary,item.tags,item.authors,item.submitted_by,...(item.attachments||[]).map(file=>file.filename)].some(value=>String(value||'').toLocaleLowerCase().includes(search))))
   .sort((a,b)=>String(b.updated_at||b.created_at||'').localeCompare(String(a.updated_at||a.created_at||'')));
 }
 function reset(){ctx=null;identity='';selection={project:'',category:'',visibility:'',favorites:false};$('#resource-dialog')?.close();$('#resource-project-dialog')?.close();$('#resource-dialogs')?.remove();}
 function render(context){
  const key=context.user.group_id+':'+context.user.id;if(key!==identity){reset();identity=key;}ctx=context;ensureDialogs();
  const projects=ctx.state.resource_projects||[],items=ctx.state.literature||[];
  if(selection.project&&selection.project!=='ungrouped'&&!projects.some(project=>project.id===selection.project))selection.project='';
  const selected=projects.find(project=>project.id===selection.project),shown=selectItems(items,projects,selection,ctx.query);
  $('#page').innerHTML=`<div class="resource-heading"><div><p class="eyebrow">SHARED RESOURCES</p><p>按自定义项目整理资料、代码、课件和实验文件，供组内成员共享。</p></div><div class="toolbar-group"><button class="button" data-resource-project-new>＋ 新建项目</button><button class="button" data-resource-export ${shown.length?'':'disabled'}>导出资源目录</button><button class="button primary" data-resource-new>＋ 上传共享资源</button></div></div>
   <section class="resource-projects" aria-label="资源项目"><button class="resource-project ${selection.project===''?'active':''}" data-resource-project="" aria-pressed="${selection.project===''}"><span>全部资源</span><strong>${items.length}</strong><small>查看可访问的共享内容</small></button><button class="resource-project ${selection.project==='ungrouped'?'active':''}" data-resource-project="ungrouped" aria-pressed="${selection.project==='ungrouped'}"><span>未归类</span><strong>${items.filter(item=>!projectId(item,projects)).length}</strong><small>可编辑资源并选择项目</small></button>${projects.map(project=>`<button class="resource-project ${selection.project===project.id?'active':''}" data-resource-project="${esc(project.id)}" aria-pressed="${selection.project===project.id}"><span>▱ ${esc(project.name)}</span><strong>${items.filter(item=>projectId(item,projects)===project.id).length}</strong><small>${esc(project.description||'点击查看项目资源')}</small></button>`).join('')}</section>
   <section class="panel resource-toolbar"><div><h2>${esc(selected?.name||(selection.project==='ungrouped'?'未归类资源':'全部共享资源'))}</h2><p>${esc(selected?.description||'在共享范围内查看、下载、收藏资源并参与讨论。')}</p></div><div class="toolbar-group">${selected?selected._can_edit?`<button class="button" data-resource-project-edit="${esc(selected.id)}">编辑项目</button><button class="button danger" data-resource-project-delete="${esc(selected.id)}">删除项目</button>`:'':''}<label>资源类型<select data-resource-category><option value="">全部类型</option>${unique(items.map(item=>item.category)).map(category=>`<option ${selection.category===category?'selected':''}>${esc(category)}</option>`).join('')}</select></label><label>共享范围<select data-resource-scope><option value="">全部范围</option><option value="group" ${selection.visibility==='group'?'selected':''}>全课题组</option><option value="subgroup" ${selection.visibility==='subgroup'?'selected':''}>小组共享</option></select></label><button class="button ${selection.favorites?'primary':''}" data-resource-favorites aria-pressed="${selection.favorites}">${selection.favorites?'★':'☆'} 只看收藏</button></div></section>
   <p class="resource-count" role="status">显示 ${shown.length} 项资源 · ${projects.length} 个自定义项目</p><div class="literature-grid">${shown.map(card).join('')||`<section class="panel resource-empty"><h2>${items.length?'没有符合条件的资源':'还没有共享资源'}</h2><p>${projects.length?'选择项目并上传资料，或调整类型和搜索条件。':'先新建资源项目，例如“组会资料”“论文阅读”“实验工具”，再上传共享文件。'}</p><button class="button primary" ${projects.length?'data-resource-new':'data-resource-project-new'}>${projects.length?'＋ 上传共享资源':'＋ 新建项目'}</button></section>`}</div>`;
  $('#page').onclick=onClick;$('#page').onchange=event=>{if(event.target.hasAttribute('data-resource-category')){selection.category=event.target.value;render(ctx);}else if(event.target.hasAttribute('data-resource-scope')){selection.visibility=event.target.value;render(ctx);}};
 }
 function card(item){
  const project=(ctx.state.resource_projects||[]).find(project=>project.id===item.resource_project_id),readers=item.readers||[],comments=item.comments||[],hasRead=readers.some(reader=>reader.user_id===ctx.user.id);
  return `<article class="literature-card panel resource-card"><header><div><div class="literature-meta"><span class="badge purple">${esc(project?.name||'未归类')}</span><span class="badge">${esc(item.category||'其他资源')}</span><span class="badge">${item.visibility==='subgroup'?esc(item.shared_group)+' · 小组共享':'全课题组'}</span></div><h2>${esc(item.title)}</h2><p class="literature-authors">${esc(item.submitted_by||'课题组成员')} 分享${item.authors?' · '+esc(item.authors):''}${item.year?' · '+esc(item.year):''}</p></div><div class="row-actions">${item._can_edit?`<button data-resource-edit="${esc(item.id)}">编辑 / 移动</button><button data-resource-delete="${esc(item.id)}">删除</button>`:''}</div></header>${item.tags?`<p class="resource-tags">${esc(item.tags)}</p>`:''}<p class="literature-summary">${esc(item.summary||'暂无资源说明').replace(/\n/g,'<br>')}</p>${item.doi&&/^https?:\/\//i.test(item.doi)?`<a class="literature-doi" href="${esc(item.doi)}" target="_blank" rel="noopener">↗ 打开在线资源</a>`:''}${ctx.attachmentLinks(item.attachments)}<div class="literature-stats"><button class="button ${item._favorited?'primary':'ghost'}" data-resource-favorite="${esc(item.id)}">${item._favorited?'★ 已收藏':'☆ 收藏'} · ${Number(item.favorite_count)||0}</button><span>${item.attachments?.length||0} 个文件 · ${Number(item.download_count)||0} 次下载</span></div><details class="resource-discussion"><summary>阅读记录与讨论 · ${readers.length} 人已读 · ${comments.length} 条评论</summary><section class="reader-zone"><div class="reader-list">${readers.length?readers.map(reader=>`<span>${esc(reader.name)}</span>`).join(''):'<small>暂无阅读记录</small>'}</div><button class="button ${hasRead?'ghost':'primary'}" data-resource-read="${esc(item.id)}" ${hasRead?'disabled':''}>${hasRead?'✓ 已阅读':'标记为已阅读'}</button></section><div class="comment-thread">${comments.map(comment=>`<div class="literature-comment"><span>${esc(comment.name)}</span><p>${esc(comment.content)}</p><time>${esc(new Date(comment.created_at).toLocaleString('zh-CN'))}</time></div>`).join('')}</div><div class="comment-composer"><textarea maxlength="2000" aria-label="资源评论" placeholder="交流使用方法、补充说明或提出问题"></textarea><button class="button primary" data-resource-comment="${esc(item.id)}">发表评论</button></div></details></article>`;
 }
 async function onClick(event){
  const button=event.target.closest('button');if(!button)return;
  if(button.hasAttribute('data-resource-project')){selection.project=button.dataset.resourceProject;render(ctx);}
  else if(button.hasAttribute('data-resource-project-new'))openProject();
  else if(button.dataset.resourceProjectEdit)openProject(button.dataset.resourceProjectEdit);
  else if(button.dataset.resourceProjectDelete)await removeProject(button.dataset.resourceProjectDelete,button);
  else if(button.hasAttribute('data-resource-new'))openEditor();
  else if(button.dataset.resourceEdit)openEditor(button.dataset.resourceEdit);
  else if(button.dataset.resourceDelete)await removeResource(button.dataset.resourceDelete,button);
  else if(button.hasAttribute('data-resource-favorites')){selection.favorites=!selection.favorites;render(ctx);}
  else if(button.hasAttribute('data-resource-export'))ctx.download('组内共享资源目录.json',JSON.stringify({resource_projects:ctx.state.resource_projects||[],literature:selectItems(ctx.state.literature||[],ctx.state.resource_projects||[],selection,ctx.query)},null,2));
  else if(button.dataset.resourceRead)await action(button.dataset.resourceRead,'read',{},button);
  else if(button.dataset.resourceFavorite)await action(button.dataset.resourceFavorite,'favorite',{},button);
  else if(button.dataset.resourceComment){const input=button.closest('article').querySelector('textarea');await action(button.dataset.resourceComment,'comment',{content:input.value},button);}
 }
 function ensureDialogs(){
  if($('#resource-dialog'))return;
  const wrapper=document.createElement('div');wrapper.id='resource-dialogs';
  wrapper.innerHTML='<dialog id="resource-project-dialog"><form id="resource-project-form"><header><h2 id="resource-project-title">新建资源项目</h2><button type="button" class="icon-button" data-resource-close="resource-project-dialog" aria-label="关闭项目编辑">×</button></header><label class="resource-field">项目名称 *<input name="name" maxlength="80" required placeholder="例如：组会资料、论文阅读、实验工具"></label><label class="resource-field">项目说明<textarea name="description" maxlength="1000"></textarea></label><p class="login-error" id="resource-project-error" role="alert"></p><footer><button type="button" class="button ghost" data-resource-close="resource-project-dialog">取消</button><button type="submit" class="button primary">保存项目</button></footer></form></dialog><dialog id="resource-dialog" class="resource-dialog"><form id="resource-form"><header><h2 id="resource-editor-title">上传共享资源</h2><button type="button" class="icon-button" data-resource-close="resource-dialog" aria-label="关闭资源编辑">×</button></header><div id="resource-fields" class="form-grid"></div><p class="login-error" id="resource-error" role="alert"></p><footer><button type="button" class="button ghost" data-resource-close="resource-dialog">取消</button><button type="submit" class="button primary">保存资源</button></footer></form></dialog>';
  document.body.appendChild(wrapper);wrapper.onclick=event=>{const button=event.target.closest('button');if(button?.dataset.resourceClose)$('#'+button.dataset.resourceClose).close();else if(button?.hasAttribute('data-resource-inline-project'))openProject();};
  $('#resource-project-form').onsubmit=saveProject;$('#resource-form').onsubmit=saveResource;
 }
 function openProject(id){
  const item=(ctx.state.resource_projects||[]).find(project=>project.id===id)||{},form=$('#resource-project-form');form.dataset.id=item.id||'';
  form.elements.name.value=item.name||'';form.elements.description.value=item.description||'';$('#resource-project-title').textContent=id?'编辑资源项目':'新建资源项目';$('#resource-project-error').textContent='';$('#resource-project-dialog').showModal();
 }
 async function saveProject(event){
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;$('#resource-project-error').textContent='';
  try{const result=await ctx.api('/records/resource_projects'+(form.dataset.id?'/'+form.dataset.id:''),{method:form.dataset.id?'PUT':'POST',body:Object.fromEntries(new FormData(form))});selection.project=result.id;$('#resource-project-dialog').close();await ctx.refresh();if($('#resource-dialog').open)$('#resource-form').elements.resource_project_id.innerHTML=projectOptions(result.id);ctx.toast('资源项目已保存');}
  catch(error){$('#resource-project-error').textContent=error.message;}finally{button.disabled=false;}
 }
 function projectOptions(selected){return '<option value="">未归类</option>'+(ctx.state.resource_projects||[]).map(project=>`<option value="${esc(project.id)}" ${selected===project.id?'selected':''}>${esc(project.name)}</option>`).join('');}
 function openEditor(id){
  const item=(ctx.state.literature||[]).find(item=>item.id===id)||{},form=$('#resource-form');form.dataset.id=item.id||'';$('#resource-editor-title').textContent=id?'编辑 / 移动资源':'上传共享资源';$('#resource-error').textContent='';
  const groups=unique((ctx.state.members||[]).map(member=>member.group)),ownGroup=ctx.state.current_member_group||'',isTeacher=ctx.user.role==='teacher';
  const field=(name,label,value='',extra='')=>`<label class="resource-field">${label}<input name="${name}" value="${esc(value)}" ${extra}></label>`;
  $('#resource-fields').innerHTML=`${field('title','资源名称 *',item.title,'required maxlength="300"')}<div class="resource-field"><label for="resource-project-select">资源项目</label><div class="resource-project-picker"><select id="resource-project-select" name="resource_project_id">${projectOptions(id?projectId(item,ctx.state.resource_projects||[]):selection.project)}</select><button type="button" class="button" data-resource-inline-project>新建项目</button></div></div><label class="resource-field">共享范围 *<select name="visibility"><option value="group">全课题组</option><option value="subgroup" ${!isTeacher&&!ownGroup?'disabled':''} ${item.visibility==='subgroup'?'selected':''}>${isTeacher?'指定小组':ownGroup?'自己小组':'自己小组（请先分组）'}</option></select></label><label class="resource-field" id="resource-shared-group-field">共享小组${isTeacher?`<select name="shared_group"><option value="">请选择小组</option>${groups.map(group=>`<option ${group===(item.shared_group||ownGroup)?'selected':''}>${esc(group)}</option>`).join('')}</select>`:`<input name="shared_group" value="${esc(ownGroup)}" readonly>`}<small>${isTeacher?'小组共享仅对所选小组成员及管理员开放。':ownGroup?'只有本小组成员及管理员可以查看和下载。':'尚未分组，请联系管理员先设置成员分组。'}</small></label>${field('category','资源类型',item.category,'list="resource-categories" maxlength="80"')}${field('tags','关键词',item.tags,'maxlength="300" placeholder="方便组内搜索"')}<datalist id="resource-categories">${unique([...categories,...(ctx.state.literature||[]).map(item=>item.category)]).map(category=>`<option value="${esc(category)}"></option>`).join('')}</datalist><label class="resource-field full">资源说明<textarea name="summary" maxlength="6000" placeholder="介绍内容、使用方法或注意事项">${esc(item.summary||'')}</textarea></label><label class="resource-field full">在线链接<input type="url" name="doi" value="${esc(item.doi||'')}" maxlength="1500" placeholder="https://..."></label><div class="resource-field full"><span>共享文件</span>${(item.attachments||[]).map(file=>`<label class="resource-remove-file"><input type="checkbox" name="remove_attachment" value="${esc(file.id)}">移除：${esc(file.filename)}</label>`).join('')}<input type="hidden" name="attachments" value="${esc(JSON.stringify(item.attachments||[]))}"><input type="file" name="attachments_files" multiple accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.ppt,.pptx,.txt,.md,.zip,.7z,.rar,.py,.ipynb,.json,.yaml,.yml"><small>支持文档、表格、课件、图片、代码、Notebook、压缩包等；每个文件不超过 25 MB，每项资源最多 10 个文件。大文件可填写在线链接。</small></div>`;
  const updateScope=()=>{$('#resource-shared-group-field').hidden=form.elements.visibility.value!=='subgroup';};form.elements.visibility.onchange=updateScope;updateScope();
  form.elements.attachments_files.onchange=()=>{if(!form.elements.title.value&&form.elements.attachments_files.files.length)form.elements.title.value=form.elements.attachments_files.files[0].name;};
  $('#resource-dialog').showModal();
 }
 async function saveResource(event){
  event.preventDefault();const form=event.currentTarget,button=form.querySelector('[type="submit"]');button.disabled=true;$('#resource-error').textContent='';
  try{
   const data=new FormData(form),removed=new Set(data.getAll('remove_attachment'));
   form.elements.attachments.value=JSON.stringify(JSON.parse(form.elements.attachments.value).filter(file=>!removed.has(file.id)));
   const scope={visibility:data.get('visibility'),shared_group:data.get('visibility')==='subgroup'?data.get('shared_group'):''};
   const attachments=await ctx.collectAttachments(form,scope);form.elements.attachments.value=JSON.stringify(attachments);form.elements.attachments_files.value='';
   const body={...Object.fromEntries(data),...scope,attachments};delete body.attachments_files;delete body.remove_attachment;
   await ctx.api('/records/literature'+(form.dataset.id?'/'+form.dataset.id:''),{method:form.dataset.id?'PUT':'POST',body});selection.project=body.resource_project_id||'ungrouped';$('#resource-dialog').close();await ctx.refresh();ctx.toast(body.visibility==='subgroup'?'共享资源已保存，仅所选小组成员及管理员可访问':'共享资源已保存，全课题组成员可以访问');
  }catch(error){$('#resource-error').textContent=error.message;}finally{button.disabled=false;}
 }
 async function removeProject(id,button){
  const project=(ctx.state.resource_projects||[]).find(project=>project.id===id);if(!project?._can_edit)return;
  if((ctx.state.literature||[]).some(item=>item.resource_project_id===id)){ctx.toast('项目中还有资源，请先编辑资源，将其移到其他项目或未归类');return;}
  if(!confirm(`确定删除空项目“${project.name}”吗？`))return;button.disabled=true;
  try{await ctx.api('/records/resource_projects/'+id,{method:'DELETE'});selection.project='';await ctx.refresh();ctx.toast('空项目已删除');}catch(error){ctx.toast(error.message);}finally{button.disabled=false;}
 }
 async function removeResource(id,button){
  const item=(ctx.state.literature||[]).find(item=>item.id===id);if(!item?._can_edit||!confirm(`确定删除共享资源“${item.title}”吗？其评论、收藏和阅读记录会一并删除。`))return;button.disabled=true;
  try{await ctx.api('/records/literature/'+id,{method:'DELETE'});await ctx.refresh();ctx.toast('共享资源已删除');}catch(error){ctx.toast(error.message);}finally{button.disabled=false;}
 }
 async function action(id,action,body,button){button.disabled=true;try{await ctx.api('/literature/'+id+'/'+action,{method:'POST',body});await ctx.refresh();ctx.toast(action==='read'?'已记录阅读':action==='favorite'?'收藏已更新':'评论已发布');}catch(error){ctx.toast(error.message);button.disabled=false;}}
 window.MedAIResources={render,reset,selectItems,projectId};
})();
