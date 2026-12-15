// Self-contained so a downloaded checklist also works without the CRM.
export function initChecklist(root,{request=null}={}){
  const find=selector=>root.querySelector(selector);
  const list=find('ul'),meter=find('progress'),count=find('#check-count');
  const form=find('form'),field=form.elements.namedItem('item');
  const warning=find('#check-warning'),notice=find('#check-notice');
  const undo=find('#check-removed'),rowTemplate=find('template');
  const key='crm-checklist-v1-'+root.dataset.checklistId;
  const blank=root.cloneNode(true);
  const retry=find('#check-retry');
  let removed=null,version=0,ready=!request,busy=false,reading=false,generation=0,disposed=false;
  let committed;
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
    if(request)notice.textContent='Пункти та позначки зберігаються в базі CRM.';
  }

  function refresh(){
    const done=items.filter(i=>i.checked).length;
    count.textContent='Виконано '+done+' із '+items.length;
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
        warning.textContent='';notice.textContent='Збережено в базі CRM.';
        render();refresh();return true;
      }catch(error){
        if(disposed)return false;
        items=clone(committed);removed=null;render();refresh();
        warning.textContent=error.status===409?'Список змінився на іншому пристрої. Завантажте актуальний список і повторіть дію.':
          'Не вдалося зберегти зміни. Оновіть список перед повторною спробою.';
        ready=false;syncControls();retry.hidden=false;
        notice.textContent='Зміни не підтверджено.';
        return false;
      }finally{busy=false;root.inert=false;}
    }
    notice.textContent='Копія збереже поточні відмітки.';
    try{
      localStorage.setItem(key,JSON.stringify(items));
      warning.textContent='';
    }catch{
      warning.textContent='Браузер не зберіг зміни. Завантажте копію перед закриттям сторінки.';
    }
    return true;
  }
  async function refreshFromServer(){
    if(!request||disposed||busy||reading)return;
    reading=true;
    const current=++generation;
    try{
      const saved=await request('GET');
      if(disposed||current!==generation)return;
      if(!ready||saved.version!==version){
        items=clone(saved.items);committed=clone(items);version=saved.version;removed=null;
        render();refresh();
      }
      ready=true;warning.textContent='';syncControls();
    }catch(error){
      if(disposed||current!==generation)return;
      warning.textContent=error.message||'Не вдалося завантажити чеклист.';
      retry.hidden=false;
    }finally{reading=false;}
  }
  retry.onclick=refreshFromServer;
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
    list.replaceChildren(...items.map((item,index)=>{
      const row=rowTemplate.content.firstElementChild.cloneNode(true);
      const box=row.querySelector('input'),remove=row.querySelector('.check-delete');
      const up=row.querySelector('.check-up'),down=row.querySelector('.check-down');
      row.querySelector('span').textContent=item.text;
      box.checked=item.checked;
      box.onchange=()=>{item.checked=box.checked;save();};
      up.disabled=index===0;
      down.disabled=index===items.length-1;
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
    const text=field.value.trim();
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

  // Only the checklist template, its own styles and the current items may leave the page.
  function copyHtml(){
    const doc=document.implementation.createHTMLDocument('Чек-лист лендінгу');
    doc.documentElement.lang='uk';
    const charset=doc.createElement('meta'),viewport=doc.createElement('meta');
    charset.setAttribute('charset','utf-8');
    viewport.name='viewport';viewport.content='width=device-width, initial-scale=1';
    doc.head.prepend(charset,viewport);
    const style=doc.createElement('style');
    style.id='checklist-styles';
    style.textContent=Array.from(document.getElementById(style.id).sheet.cssRules,rule=>rule.cssText).join('\n');
    doc.head.append(style);
    const main=doc.createElement('main'),title=doc.createElement('h1');
    title.textContent=doc.title;
    const copy=doc.importNode(blank,true);
    copy.hidden=false;
    copy.dataset.checklistId=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
    copy.querySelector('ul').replaceChildren(...items.map(item=>{
      const li=doc.createElement('li');
      li.textContent=item.text;
      li.toggleAttribute('data-checked',item.checked);
      return li;
    }));
    copy.querySelector('#check-count').textContent=count.textContent;
    copy.querySelector('progress').replaceWith(doc.importNode(meter,true));
    main.append(title,copy);
    const script=doc.createElement('script');
    script.textContent='('+initChecklist.toString()+')(document.getElementById("checklist"));';
    doc.body.className='checklist-page';
    doc.body.append(main,script);
    return '<!doctype html>\n'+doc.documentElement.outerHTML;
  }
  find('#check-save').onclick=()=>{
    try{
      const url=URL.createObjectURL(new Blob([copyHtml()],{type:'text/html;charset=utf-8'}));
      const link=document.createElement('a');
      link.href=url;link.download='Чек-лист лендінгу — копія.html';
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      notice.textContent='Копію підготовлено до завантаження.';
    }catch{
      notice.textContent='Не вдалося створити копію. Спробуйте ще раз.';
    }
  };
  render();refresh();syncControls();
  return {
    refresh:refreshFromServer,
    dispose(){disposed=true;generation++;root.inert=false;}
  };
}
