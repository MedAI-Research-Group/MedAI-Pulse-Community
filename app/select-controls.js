/* Keep native form state and events; render menus as ordinary HTML. */
(function(){
 'use strict';
 const controls=new WeakMap();
 let active=null,sequence=0,typeahead='',typedAt=0;
 const supported=select=>!select.multiple&&(!select.hasAttribute('size')||Number(select.size)<=1);
 const enabled=(select,index)=>{const option=select.options[index];return option&&!option.disabled&&!option.parentElement.disabled&&!option.hidden;};
 function name(select){
  return select.getAttribute('aria-label')||[...(select.labels||[])].map(label=>[...label.childNodes].filter(node=>node.nodeType===3||node.nodeType===1&&!node.matches('select,button,input,textarea,datalist,small')).map(node=>node.textContent).join('').trim()).filter(Boolean).join(' ')||select.parentElement.querySelector('label')?.textContent.trim()||select.name||'选择选项';
 }
 function sync(select){
  const button=controls.get(select);if(!button)return;
  button.querySelector('span').textContent=select.selectedOptions[0]?.textContent||'请选择';
  button.disabled=select.disabled||Boolean(select.closest('fieldset[disabled]'));
  button.setAttribute('aria-label',name(select));
  button.setAttribute('aria-required',String(select.required));
  if(select.hasAttribute('data-status'))button.dataset.status=select.dataset.status;else delete button.dataset.status;
 }
 function close(focus=false){
  if(!active)return;
  const old=active;active=null;
  old.button.setAttribute('aria-expanded','false');old.button.removeAttribute('aria-controls');old.button.removeAttribute('aria-activedescendant');
  old.menu.remove();
  if(focus&&old.button.isConnected)old.button.focus({preventScroll:true});
 }
 function position(){
  if(!active)return;
  if(!active.select.isConnected||active.button.disabled||!active.button.getClientRects().length){close();return;}
  const {button,menu}=active,rect=button.getBoundingClientRect(),gap=4,margin=8;
  menu.style.width=Math.min(Math.max(rect.width,140),innerWidth-margin*2)+'px';
  const below=innerHeight-rect.bottom-margin,above=rect.top-margin;
  const down=below>=Math.min(menu.scrollHeight,250)||below>=above;
  menu.style.maxHeight=Math.max(50,Math.min(360,(down?below:above)-gap))+'px';
  menu.style.left=Math.max(margin,Math.min(rect.left,innerWidth-menu.offsetWidth-margin))+'px';
  menu.style.top=(down?rect.bottom+gap:Math.max(margin,rect.top-menu.offsetHeight-gap))+'px';
 }
 function highlight(index,scroll=true){
  if(!active||!enabled(active.select,index))return;
  active.index=index;
  active.menu.querySelectorAll('[role=option]').forEach(option=>option.toggleAttribute('data-active',Number(option.dataset.index)===index));
  const option=active.menu.querySelector(`[data-index="${index}"]`);
  active.button.setAttribute('aria-activedescendant',option.id);
  if(scroll)option.scrollIntoView({block:'nearest'});
 }
 function choose(index){
  if(!active||!enabled(active.select,index))return;
  const {select}=active,changed=select.selectedIndex!==index;
  select.selectedIndex=index;close(true);sync(select);
  if(changed){select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));}
 }
 function open(select){
  const button=controls.get(select);sync(select);if(!button||button.disabled)return;
  if(active?.select===select){close(true);return;}
  close();
  const menu=document.createElement('div');menu.className='ui-select-menu';menu.id='ui-select-menu-'+(++sequence);menu.setAttribute('role','listbox');menu.setAttribute('aria-label',name(select));
  for(const child of select.children){
   const options=child.tagName==='OPTGROUP'?[...child.children]:[child];
   if(child.tagName==='OPTGROUP'){const heading=document.createElement('div');heading.className='ui-select-group';heading.textContent=child.label;menu.append(heading);}
   for(const option of options){
    if(option.tagName!=='OPTION'||option.hidden)continue;
    const index=[...select.options].indexOf(option),entry=document.createElement('div');
    entry.className='ui-select-option';entry.id=menu.id+'-'+index;entry.dataset.index=index;entry.setAttribute('role','option');entry.setAttribute('aria-selected',String(index===select.selectedIndex));entry.setAttribute('aria-disabled',String(!enabled(select,index)));entry.textContent=option.textContent;
    entry.onpointermove=()=>highlight(index,false);entry.onpointerdown=event=>event.preventDefault();entry.onclick=event=>{event.stopPropagation();choose(index);};menu.append(entry);
   }
  }
  // A popup inside a modal belongs to that modal's focus and interaction scope.
  const host=select.closest('dialog[open]')||document.body;
  if(typeof menu.showPopover==='function')menu.setAttribute('popover','manual');
  host.append(menu);active={select,button,menu,index:select.selectedIndex};
  if(menu.hasAttribute('popover'))menu.showPopover();
  button.setAttribute('aria-expanded','true');button.setAttribute('aria-controls',menu.id);button.focus({preventScroll:true});
  position();highlight(enabled(select,select.selectedIndex)?select.selectedIndex:[...select.options].findIndex((_,i)=>enabled(select,i)));
 }
 function keys(event,select){
  const key=event.key;
  if(key==='Tab'){close();return;}
  if(key==='Escape'&&active){event.preventDefault();event.stopPropagation();close(true);return;}
  if(['ArrowDown','ArrowUp','Home','End','Enter',' '].includes(key)){
   event.preventDefault();event.stopPropagation();
   if(active?.select!==select){open(select);return;}
   if(key==='Enter'||key===' '){choose(active.index);return;}
   const indexes=[...select.options].map((_,i)=>i).filter(i=>enabled(select,i));
   const current=indexes.indexOf(active.index),next=key==='Home'?0:key==='End'?indexes.length-1:Math.max(0,Math.min(indexes.length-1,current+(key==='ArrowUp'?-1:1)));
   highlight(indexes[next]);return;
  }
  if(key.length===1&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
   event.preventDefault();if(active?.select!==select)open(select);
   const timestamp=Date.now();typeahead=timestamp-typedAt>700?key:typeahead+key;typedAt=timestamp;
   const index=[...select.options].findIndex((option,i)=>enabled(select,i)&&option.textContent.trim().toLocaleLowerCase().startsWith(typeahead.toLocaleLowerCase()));highlight(index);
  }
 }
 function enhance(select){
  if(controls.has(select)||!supported(select))return;
  const style=getComputedStyle(select),parentStyle=getComputedStyle(select.parentElement),button=document.createElement('button');
  button.type='button';button.className='select-trigger '+select.className;button.setAttribute('role','combobox');button.setAttribute('aria-haspopup','listbox');button.setAttribute('aria-expanded','false');
  for(const property of ['height','min-height','max-width','padding-top','padding-right','padding-bottom','padding-left','border-radius','font-family','font-size','font-weight','line-height','letter-spacing'])button.style.setProperty(property,style.getPropertyValue(property));
  button.style.width=['grid','inline-grid','table-cell'].includes(parentStyle.display)||select.getBoundingClientRect().width>=select.parentElement.clientWidth*.9?'100%':style.width;
  button.append(document.createElement('span'));controls.set(select,button);
  select.dataset.uiSelect='';select.setAttribute('aria-hidden','true');select.tabIndex=-1;select.after(button);sync(select);
  button.onclick=event=>{event.preventDefault();event.stopPropagation();open(select);};button.onkeydown=event=>keys(event,select);
  select.addEventListener('focus',()=>button.focus({preventScroll:true}));
  select.addEventListener('click',event=>{event.preventDefault();open(select);});
  select.addEventListener('invalid',event=>{event.preventDefault();button.focus();button.setAttribute('aria-invalid','true');open(select);});
 }
 function scan(node){if(node.nodeType!==1)return;if(node.matches('select'))enhance(node);node.querySelectorAll('select').forEach(enhance);}
 document.querySelectorAll('select').forEach(enhance);
 new MutationObserver(changes=>{
  for(const change of changes){
   if(change.type==='childList'){
    change.addedNodes.forEach(scan);
    const select=change.target.closest?.('select');if(select)sync(select);
    for(const node of change.removedNodes)if(node.nodeType===1&&node.matches('select')&&!node.isConnected)controls.get(node)?.remove();
   }else if(change.target.matches('select'))sync(change.target);else if(change.target.matches('fieldset'))change.target.querySelectorAll('select').forEach(sync);
  }
  if(active){if(!active.select.isConnected)close();else position();}
 }).observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['disabled','selected','data-status']});
 document.addEventListener('change',event=>{if(event.target.matches('select')){sync(event.target);controls.get(event.target)?.removeAttribute('aria-invalid');}},true);
 document.addEventListener('reset',event=>setTimeout(()=>event.target.querySelectorAll('select').forEach(sync),0));
 document.addEventListener('pointerdown',event=>{if(active&&!active.menu.contains(event.target)&&!active.button.contains(event.target))close();},true);
 document.addEventListener('keydown',event=>{if(event.key==='Escape'&&active){event.preventDefault();event.stopPropagation();close(true);}},true);
 document.addEventListener('scroll',event=>{if(active&&!active.menu.contains(event.target))position();},true);
 document.addEventListener('close',()=>close(),true);
 window.addEventListener('resize',position);
})();
