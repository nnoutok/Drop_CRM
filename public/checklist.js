function checklistTitle(value){
  // Старі пункти можуть містити номер, введений вручну.
  const title=value.trim().replace(/^\d+\.\s+/,'');
  return title.charAt(0).toLocaleUpperCase('uk-UA')+title.slice(1);
}

export function initChecklist(root,{request=null}={}){
  const find=selector=>root.querySelector(selector);
  const list=find('ul'),meter=find('progress'),count=find('#check-count');
  const clearChecks=find('#check-clear');
  const form=find('#check-form'),field=form.elements.namedItem('item');
  const warning=find('#check-warning'),notice=find('#check-notice');
  const undo=find('#check-removed'),rowTemplate=find('template');
  const key='crm-checklist-v1-'+root.dataset.checklistId;
  const retry=find('#check-retry');
  let removed=null,editing=null,version=0,ready=!request,busy=false,reading=false,generation=0,disposed=false;
  let committed,saveError='';
  const clone=list=>list.map(item=>({...item}));
  let items=Array.from(list.children,li=>({text:li.textContent.trim(),checked:li.hasAttribute('data-checked')}));
  try{
    const saved=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(saved)&&saved.every(i=>i&&typeof i.text==='string'&&i.text.trim()&&i.text.length<=300&&typeof i.checked==='boolean')){
      if(!request)items=saved;
    }
  }catch{
    if(!request)warning.textContent='Не вдалося прочитати збережений список у цьому браузері.';
  }
  committed=clone(items);
  function syncControls(){
    root.classList.toggle('check-unavailable',!ready);
    retry.hidden=true;
  }

  function refresh(){
    const done=items.filter(i=>i.checked).length;
    clearChecks.disabled=!done||editing!==null;
    count.textContent=items.length?'Виконано '+done+' із '+items.length:'';
    meter.max=items.length||1;
    meter.value=done;
    meter.hidden=!items.length;
    list.hidden=!items.length;
    find('#check-empty').hidden=!!items.length;
    undo.hidden=!removed;
  }
  async function save(){
    refresh();
    if(request){
      busy=true;generation++;root.inert=true;
      notice.textContent='Зберігаємо…';
      try{
        const saved=await request('PUT',{items,version});
        if(disposed)return false;
        version=saved.version;items=clone(saved.items);committed=clone(items);
        saveError='';warning.textContent='';retry.hidden=true;notice.textContent='Збережено в базі CRM.';
        render();refresh();return true;
      }catch(error){
        if(disposed)return false;
        items=clone(committed);removed=null;render();refresh();
        saveError=error.status===409?'Список змінився на іншому пристрої. Оновіть список і повторіть дію.':
          'Збереження не підтверджено. '+(error instanceof SyntaxError?'Сервер повернув неочікувану відповідь.':error.message);
        warning.textContent=saveError;
        retry.hidden=false;
        notice.textContent='Зміни не підтверджено.';
        return false;
      }finally{busy=false;root.inert=false;}
    }
    notice.textContent='Зміни збережено в цьому браузері.';
    try{
      localStorage.setItem(key,JSON.stringify(items));
      warning.textContent='';
    }catch{
      warning.textContent='Браузер не зміг зберегти зміни.';
    }
    return true;
  }
  async function refreshFromServer(){
    if(!request||disposed||busy||reading||editing!==null)return;
    reading=true;
    const current=++generation;
    try{
      const saved=await request('GET');
      if(disposed||current!==generation||editing!==null)return;
      if(!ready||saved.version!==version){
        items=clone(saved.items);committed=clone(items);version=saved.version;removed=null;
        render();refresh();
      }
      ready=true;syncControls();
      warning.textContent=saveError;
      retry.hidden=!saveError;
    }catch(error){
      if(disposed||current!==generation)return;
      warning.textContent=error.message||'Не вдалося завантажити чеклист.';
      retry.hidden=false;
    }finally{reading=false;}
  }
  retry.onclick=()=>{saveError='';refreshFromServer();};
  function focusEdit(index){
    list.children[index]?.querySelector('.check-edit')?.focus({preventScroll:true});
  }
  function cancelEdit(){
    const index=editing;
    editing=null;render();focusEdit(index);
  }
  async function renameItem(index,input){
    const text=checklistTitle(input.value);
    if(!text){input.setCustomValidity('Введіть назву пункту.');input.reportValidity();return;}
    if(text===items[index].text){cancelEdit();return;}
    items[index].text=text;
    editing=null;render();
    if(await save()&&!disposed){focusEdit(index);notice.textContent='Назву пункту змінено.';}
  }
  async function moveItem(index,direction){
    const destination=index+direction;
    if(busy||!ready||destination<0||destination>=items.length)return;
    const [item]=items.splice(index,1);
    items.splice(destination,0,item);
    render();
    if(!await save()||disposed)return;
    const row=list.children[destination];
    if(!row)return;
    const preferred=row.querySelector(direction<0?'.check-up':'.check-down');
    const alternate=row.querySelector(direction<0?'.check-down':'.check-up');
    (preferred.disabled?(alternate.disabled?row.querySelector('input'):alternate):preferred).focus({preventScroll:true});
    notice.textContent='Пункт переміщено на позицію '+(destination+1)+'.';
  }
  function render(){
    clearChecks.disabled=editing!==null||!items.some(item=>item.checked);
    undo.querySelector('button').disabled=editing!==null;
    field.disabled=editing!==null;
    form.querySelector('button').disabled=editing!==null;
    list.replaceChildren(...items.map((item,index)=>{
      const row=rowTemplate.content.firstElementChild.cloneNode(true);
      const box=row.querySelector('input'),remove=row.querySelector('.check-delete');
      const up=row.querySelector('.check-up'),down=row.querySelector('.check-down');
      const edit=row.querySelector('.check-edit'),editor=row.querySelector('.check-editor'),name=row.querySelector('.check-name');
      const title=checklistTitle(item.text);
      row.querySelector('label span').textContent=(index+1)+'. '+title;
      box.checked=item.checked;
      box.onchange=()=>{item.checked=box.checked;save();};
      const isEditing=editing===index;
      row.querySelector('label').hidden=isEditing;
      row.querySelector('.check-actions').hidden=isEditing;
      editor.hidden=!isEditing;
      if(editing!==null&&!isEditing){
        box.disabled=true;
        for(const button of row.querySelectorAll('.check-actions button'))button.disabled=true;
      }
      if(isEditing){
        name.value=title;
        name.oninput=()=>name.setCustomValidity('');
        name.onkeydown=event=>{
          if(event.key==='Enter'){event.preventDefault();renameItem(index,name);}
          if(event.key==='Escape'){event.preventDefault();cancelEdit();}
        };
        row.querySelector('.check-confirm').onclick=()=>renameItem(index,name);
        row.querySelector('.check-cancel').onclick=cancelEdit;
      }
      edit.setAttribute('aria-label','Перейменувати пункт «'+item.text+'»');
      edit.onclick=()=>{
        if(busy||!ready||editing!==null)return;
        editing=index;render();
        const input=list.children[index].querySelector('.check-name');
        input.focus();input.select();
      };
      up.disabled=editing!==null||index===0;
      down.disabled=editing!==null||index===items.length-1;
      up.setAttribute('aria-label','Перемістити вгору пункт «'+item.text+'»');
      down.setAttribute('aria-label','Перемістити вниз пункт «'+item.text+'»');
      up.onclick=()=>moveItem(index,-1);
      down.onclick=()=>moveItem(index,1);
      remove.setAttribute('aria-label','Видалити пункт «'+item.text+'»');
      remove.onclick=async()=>{
        removed={index,item};
        items.splice(index,1);
        render();
        if(await save())undo.querySelector('button').focus({preventScroll:true});
      };
      return row;
    }));
  }
  clearChecks.onclick=()=>{
    if(!ready||busy||disposed||editing!==null)return;
    for(const item of items)item.checked=false;
    render();
    save();
  };
  undo.querySelector('button').onclick=async()=>{
    if(!removed)return;
    const {index,item}=removed;
    items.splice(index,0,item);
    removed=null;
    render();
    if(await save())list.children[index].querySelector('input').focus();
  };
  field.oninput=()=>field.setCustomValidity('');
  form.onsubmit=async event=>{
    event.preventDefault();
    if(!ready||busy||disposed||editing!==null)return;
    const text=checklistTitle(field.value);
    if(!text){
      field.setCustomValidity('Введіть назву пункту.');
      field.reportValidity();
      return;
    }
    items.push({text,checked:false});
    field.value='';
    render();
    if(!await save())field.value=text;
    field.focus();
  };

  render();refresh();syncControls();
  return {
    refresh:refreshFromServer,
    dispose(){disposed=true;generation++;root.inert=false;}
  };
}
