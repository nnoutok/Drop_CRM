// Self-contained so a downloaded checklist also works without the CRM.
export function initChecklist(root){
  const find=selector=>root.querySelector(selector);
  const list=find('ul'),meter=find('progress'),count=find('#check-count');
  const form=find('form'),field=form.elements.namedItem('item');
  const warning=find('#check-warning'),notice=find('#check-notice');
  const undo=find('#check-removed'),rowTemplate=find('template');
  const key='crm-checklist-v1-'+root.dataset.checklistId;
  const blank=root.cloneNode(true);
  let removed=null;
  let items=Array.from(list.children,li=>({text:li.textContent.trim(),checked:li.hasAttribute('data-checked')}));
  try{
    const saved=JSON.parse(localStorage.getItem(key));
    if(Array.isArray(saved)&&saved.every(i=>i&&typeof i.text==='string'&&typeof i.checked==='boolean'))items=saved;
  }catch{
    warning.textContent='Не вдалося прочитати збережений список у цьому браузері.';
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
  function save(){
    refresh();
    notice.textContent='Копія збереже поточні відмітки.';
    try{
      localStorage.setItem(key,JSON.stringify(items));
      warning.textContent='';
    }catch{
      warning.textContent='Браузер не зберіг зміни. Завантажте копію перед закриттям сторінки.';
    }
  }
  function render(){
    list.replaceChildren(...items.map((item,index)=>{
      const row=rowTemplate.content.firstElementChild.cloneNode(true);
      const box=row.querySelector('input'),remove=row.querySelector('button');
      row.querySelector('span').textContent=item.text;
      box.checked=item.checked;
      box.onchange=()=>{item.checked=box.checked;save();};
      remove.setAttribute('aria-label','Видалити пункт «'+item.text+'»');
      remove.onclick=()=>{
        removed={index,item};
        items.splice(index,1);
        render();save();
        undo.querySelector('button').focus({preventScroll:true});
      };
      return row;
    }));
  }
  undo.querySelector('button').onclick=()=>{
    if(!removed)return;
    const {index,item}=removed;
    items.splice(index,0,item);
    removed=null;
    render();save();
    list.children[index].querySelector('input').focus();
  };
  field.oninput=()=>field.setCustomValidity('');
  form.onsubmit=event=>{
    event.preventDefault();
    const text=field.value.trim();
    if(!text){
      field.setCustomValidity('Введіть назву пункту.');
      field.reportValidity();
      return;
    }
    items.push({text,checked:false});
    field.value='';
    render();save();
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
  render();refresh();
}
