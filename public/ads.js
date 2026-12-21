// ISO calendar days are counted inclusively, without local DST transitions.
export function splitAdSpend(from,to,total){
  const start=Date.parse(from),length=(Date.parse(to)-start)/86400000+1;
  if(!Number.isInteger(length)||length<1||length>366)return [];
  return Array.from({length},(_,i)=>({
    day:new Date(start+i*86400000).toISOString().slice(0,10),
    cents:Math.floor(total/length)+(i<total%length?1:0)
  }));
}

export function initAds({api,state,today,stamp,cash,escape,load}){
  const $=s=>document.querySelector(s);
  const form=$('#ad-form'),date=$('#ad-date'),save=$('#ad-save'),note=$('#ad-note');
  const shift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  const drafts=new Map(),saved=new Map();
  const inputs=()=>[...form.querySelectorAll('input')];
  const cents=el=>Math.round(Number(el.value.replace(',','.'))*100);
  const price=(v,n)=>n&&v!=null?cash(Math.round(v/n)/100):'—';
  const history=$('#ad-history');
  let historyRequest=0;
  const time=new Intl.DateTimeFormat('uk-UA',{timeZone:'Europe/Kyiv',hour:'2-digit',minute:'2-digit'});
  async function showHistory(id,name){
    const request=++historyRequest;
    const days=new Map(),status=$('#ad-history-status'),list=$('#ad-history-days');
    for(const row of saved.values()){
      if(row.items[id]!=null)days.set(row.day,{amount:row.items[id],changes:[]});
    }
    const counts=new Map();
    for(const r of stats)if(r.product_id===id)counts.set(r.day,(counts.get(r.day)||0)+r.total);
    const draw=()=>{
      const sum=[...days.values()].reduce((n,r)=>n+r.amount,0);
      $('#ad-history-total').textContent=error?'Витрати недоступні':'За весь час · '+cash(sum/100);
      list.innerHTML=days.size?'<div class="ad-hline"><span>Дата</span><span>Витрати</span><span>Заявки</span><span>Ціна заявки</span></div>'+
        [...days.keys()].sort().reverse().map(d=>{
          const {amount,changes}=days.get(d),n=counts.get(d)||0;
          const line='<span>'+stamp(d)+'</span><b>'+cash(amount/100)+'</b><span>'+n+'</span><span>'+price(amount,n)+'</span>';
          if(!changes.length)return '<div class="ad-hline">'+line+'</div>';
          const initial=changes[0].before_cents;
          return '<details><summary class="ad-hline">'+line+'</summary>'+
            (initial?'<p>Раніше внесено · '+cash(initial/100)+'</p>':'')+
            changes.map(c=>{
              const delta=c.after_cents-c.before_cents;
              return '<p>'+time.format(new Date(c.recorded_at))+' · '+(delta>0?'+':'−')+cash(Math.abs(delta)/100)+
                ' → '+cash(c.after_cents/100)+'</p>';
            }).join('')+'</details>';
        }).join(''):'';
    };
    $('#ad-history-name').textContent=name;
    status.textContent='Завантажуємо зміни…';
    draw();
    history.showModal();
    try{
      const {entries}=await api('/api/ads/history?product='+encodeURIComponent(id));
      if(request!==historyRequest||!history.open)return;
      for(const c of entries){
        if(!days.has(c.day))days.set(c.day,{amount:0,changes:[]});
        days.get(c.day).changes.push(c);
      }
      draw();
      status.textContent=error||(!days.size?'Витрат ще немає.':entries.length?'Натисніть на дату зі стрілкою, щоб побачити зміни.':'Збережено лише денні підсумки.');
    }catch(err){
      if(request===historyRequest)status.textContent=err.message;
    }
  }
  const version=()=>saved.get(day)?.version??0;
  let day=today(),stats=[],error='',busy=false,key='',epoch=0;
  function update(data){
    stats=data.rows;
    error=data.adsError||'';
    for(const row of data.ads||[]){
      if((saved.get(row.day)?.version??0)<row.version)saved.set(row.day,row);
    }
  }
  function rows(range){
    return [...saved.values()].filter(r=>!range||r.day>=range.from&&r.day<=range.to);
  }
  function render(){
    const yesterday=shift(today(),-1);
    date.value=day;date.max=today();date.min='0001-01-01';
    $('#ad-next').disabled=day>=today();
    $('#ad-period').disabled=busy||!!error||!state.products.length;
    $('#ad-prev').disabled=day===date.min;
    $('#ad-today').setAttribute('aria-pressed',day===today());
    $('#ad-yesterday').setAttribute('aria-pressed',day===yesterday);
    const counts=new Map();
    for(const r of stats)if(r.day===day)counts.set(r.product_id,(counts.get(r.product_id)||0)+r.total);
    const lifetime=new Map();
    for(const row of saved.values())for(const [id,amount] of Object.entries(row.items)){
      lifetime.set(id,(lifetime.get(id)||0)+amount);
    }
    const values=saved.get(day)?.items||{},draft=drafts.get(day);
    const catalog=new Map(state.products.map(p=>[p.id,p.name]));
    for(const id of Object.keys(values))if(!catalog.has(id))catalog.set(id,'Видалений товар · '+id.slice(0,6));
    const editing=draft?.editing;
    $('#ad-input-title').textContent=editing?'Нова сума за день':'Додати витрати';
    const next=JSON.stringify([day,version(),[...catalog],error,busy,editing]);
    if(next!==key){
      key=next;
      $('#ad-items').innerHTML=[...catalog].map(([id,name])=>
        '<div class="ad-row"><div><strong class="ad-product-name">'+escape(name)+'</strong>'+
        (values[id]!=null&&!error?'<div class="ad-saved">'+cash(values[id]/100)+
          ' <button type="button" data-ad-edit="'+escape(id)+'">'+(editing===id?'Скасувати':'Редагувати')+'</button></div>':'')+
        '</div>'+
        '<button type="button" class="ad-history-btn" data-ad-history="'+escape(id)+'" aria-haspopup="dialog" title="Історія витрат" aria-label="Історія витрат — '+escape(name)+'">'+
        '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4v6h6M3.4 10a9 9 0 1 1 1.5 7M12 7v5l3.5 2"/></svg><span>Історія витрат</span></button>'+
        '<label class="ad-money">'+
        '<input data-id="'+escape(id)+'" aria-label="'+(editing===id?'Нова сума за день':'Додати витрати')+' — '+escape(name)+'" inputmode="decimal" autocomplete="off" '+
        'pattern="[0-9]{1,9}([.,][0-9]{1,2})?" title="Введіть невід’ємну суму з точністю до копійок" placeholder="0,00"><span>₴</span></label>'+
        '<span class="ad-count"></span><span class="ad-lifetime"></span><span class="ad-price"></span></div>'
      ).join('')||'<p class="empty">Додайте товар у розділі «Товари», щоб внести витрати.</p>';
      for(const el of inputs()){
        const id=el.dataset.id;
        el.value=draft?.values.get(id)??'';
        el.disabled=busy||!!error||!!editing&&editing!==id;
        el.required=editing===id;
        el.closest('.ad-row').classList.toggle('ad-editing',editing===id);
      }
    }
    for(const el of inputs()){
      const row=el.closest('.ad-row');
      row.querySelector('.ad-count').textContent=counts.get(el.dataset.id)||0;
      row.querySelector('.ad-lifetime').textContent=error?'—':cash((lifetime.get(el.dataset.id)||0)/100);
    }
    const other=[...counts].reduce((n,[id,count])=>catalog.has(id)?n:n+count,0);
    let extra=$('#ad-other');
    if(other&&!extra){
      extra=document.createElement('div');extra.id='ad-other';extra.className='ad-row';
      extra.innerHTML='<strong>Без прив’язки до товару</strong><span class="ad-history-empty">—</span><span>—</span><span class="ad-count"></span><span class="ad-lifetime">—</span><span>—</span>';
      $('#ad-items').append(extra);
    }
    if(other)extra.querySelector('.ad-count').textContent=other;
    else extra?.remove();
    totals();
  }
  function totals(){
    let sum=0,count=Number($('#ad-other .ad-count')?.textContent||0);
    const values=saved.get(day)?.items||{};
    const draft=drafts.get(day),conflict=draft&&draft.version!==version();
    let pending=0,valid=true;
    for(const el of inputs()){
      const row=el.closest('.ad-row'),n=Number(row.querySelector('.ad-count').textContent);
      const v=values[el.dataset.id];
      row.lastElementChild.textContent=error?'—':price(v??0,n);
      row.lastElementChild.title=!n?'Немає заявок за день':v==null?'Витрати ще не внесено':cash(v/100)+' / '+n;
      count+=n;sum+=v||0;
      const change=cents(el)-(draft?.editing===el.dataset.id?v||0:0);
      el.setCustomValidity((v||0)+change>99999999999?'Завелика сума за день.':'');
      if(!el.validity.valid)valid=false;
      pending+=change;
    }
    $('#ad-spent').textContent=error?'—':cash(sum/100);
    $('#ad-leads').textContent=count;
    $('#ad-average').textContent=price(error?null:sum,count);
    for(const button of form.querySelectorAll('[data-ad-edit]')){
      button.disabled=busy||!!draft&&draft.editing!==button.dataset.adEdit;
    }
    save.hidden=busy||!!error||!draft||!!conflict;
    save.disabled=save.hidden||!valid||pending===0;
    save.textContent=draft?.editing?'Зберегти зміни':valid&&pending>0?'Додати '+cash(pending/100):'Додати витрати';
    $('#ad-reset').hidden=!conflict||busy;
    note.dataset.state=error||conflict?'error':busy?'busy':draft?'draft':saved.has(day)?'saved':'';
    note.textContent=error||(busy?'Зберігаємо…':conflict?'Витрати змінено на іншому пристрої. Завантаження замінить чернетку.':
      draft?(valid?'Буде за день · '+cash((sum+pending)/100):'Введіть коректну суму'):saved.has(day)?'Збережено · '+stamp(day):'');
  }
  form.onclick=e=>{
    const historyButton=e.target.closest('[data-ad-history]');
    if(historyButton){
      showHistory(historyButton.dataset.adHistory,historyButton.closest('.ad-row').querySelector('.ad-product-name').textContent);
      return;
    }
    const button=e.target.closest('[data-ad-edit]');
    if(!button||button.disabled)return;
    const id=button.dataset.adEdit;
    if(drafts.get(day)?.editing===id)drafts.delete(day);
    else{
      const current=saved.get(day).items[id];
      drafts.set(day,{version:version(),editing:id,values:new Map([[id,String(current/100).replace('.',',')]])});
    }
    render();
    const active=inputs().find(el=>el.dataset.id===id);
    active?.focus();active?.select();
  };
  form.oninput=()=>{
    const draft=drafts.get(day);
    const values=new Map(inputs().filter(el=>el.value!=='').map(el=>[el.dataset.id,el.value]));
    if(!draft?.editing&&!values.size)drafts.delete(day);
    else drafts.set(day,{version:draft?.version??version(),editing:draft?.editing,values});
    totals();
  };
  form.onkeydown=e=>{
    if(e.key!=='Enter'||e.target.tagName!=='INPUT')return;
    const list=inputs().filter(el=>!el.disabled),next=list[list.indexOf(e.target)+1];
    if(next){e.preventDefault();next.focus();next.select()}
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled)return;
    const target=day,session=epoch;
    const items={...saved.get(day)?.items};
    const draft=drafts.get(day);
    for(const el of inputs()){
      if(!el.value||el.disabled)continue;
      const id=el.dataset.id;
      items[id]=draft.editing===id?cents(el):(items[id]||0)+cents(el);
    }
    const body=JSON.stringify({day,version:version(),items});
    busy=true;render();
    try{
      const result=await api('/api/ads',{method:'PUT',body});
      if(session!==epoch)return;
      update({rows:stats,ads:[result]});
      drafts.delete(target);
      await load();
    }catch(err){
      if(session!==epoch)return;
      if(err.status===409)await load();
      if(session===epoch){busy=false;render();note.dataset.state='error';note.textContent=err.message;}
      return;
    }
    if(session===epoch){busy=false;render()}
  };
  function go(value){
    if(value&&value<=today()&&value>='0001-01-01')day=value;
    render();
  }
  $('#ad-reset').onclick=()=>{drafts.delete(day);key='';render()};
  date.onchange=()=>go(date.value);
  $('#ad-prev').onclick=()=>go(shift(day,-1));
  $('#ad-next').onclick=()=>go(shift(day,1));
  $('#ad-today').onclick=()=>go(today());
  $('#ad-yesterday').onclick=()=>go(shift(today(),-1));
  const modal=$('#ad-range'),rangeForm=$('#ad-range-form'),product=$('#ad-product');
  const start=$('#ad-from'),end=$('#ad-to'),amount=$('#ad-amount'),split=$('#ad-split');
  const confirm=$('#ad-confirm'),replace=$('#ad-replace'),apply=$('#ad-apply'),message=$('#ad-range-error');
  const weekday=new Intl.DateTimeFormat('uk-UA',{weekday:'short',timeZone:'UTC'});
  let plan=null;
  function showError(text){
    message.textContent=text;
    message.hidden=!text;
  }
  function preview(){
    plan=null;apply.disabled=true;split.hidden=true;confirm.hidden=true;replace.checked=false;
    showError('');
    const from=start.value,to=end.value,id=product.value;
    if(!from||!to||!id)return;
    if(from>to||to>today()||!start.validity.valid||!end.validity.valid)return showError('Виберіть дати від початкової до кінцевої, не пізніше сьогодні.');
    if(!amount.value)return;
    if(!amount.validity.valid||!cents(amount))return showError('Введіть суму від 0,01 грн з точністю до копійок.');
    const total=cents(amount),parts=splitAdSpend(from,to,total);
    if(!parts.length)return showError('Виберіть період до 366 днів.');
    const dirty=parts.find(p=>drafts.has(p.day));
    if(dirty)return showError('Спершу збережіть зміни за '+stamp(dirty.day)+'.');
    let oldSum=0;
    const versions=[];
    split.innerHTML='<div><span>Дата</span><span>Було, ₴</span><span>Буде, ₴</span></div>'+parts.map(p=>{
      const row=saved.get(p.day),old=row?.items[id];
      versions.push(row?.version??0);
      oldSum+=old||0;
      return '<div><span>'+weekday.format(new Date(p.day))+' '+stamp(p.day)+'</span><span>'+
        (old==null?'—':(old/100).toLocaleString('uk-UA'))+'</span><span>'+(p.cents/100).toLocaleString('uk-UA')+'</span></div>';
    }).join('');
    split.hidden=false;
    confirm.hidden=!oldSum;
    confirm.querySelector('span').textContent='Замінити вже внесені '+cash(oldSum/100)+' для цього товару на '+cash(total/100)+' за весь період.';
    plan={from,to,id,total,versions};
    apply.disabled=!!oldSum;
  }
  function setPeriod(first,last){
    start.value=first;end.value=last;preview();
  }
  function lastWeekdays(){
    const friday=shift(today(),-((new Date(today()).getUTCDay()+2)%7));
    setPeriod(shift(friday,-4),friday);
  }
  $('#ad-period').onclick=()=>{
    product.replaceChildren(...state.products.map(p=>new Option(p.name,p.id)));
    start.max=end.max=today();amount.value='';
    lastWeekdays();
    modal.showModal();
    amount.focus();
  };
  $('#ad-weekdays').onclick=lastWeekdays;
  $('#ad-week').onclick=()=>setPeriod(shift(today(),-6),today());
  $('#ad-cancel').onclick=()=>modal.close();
  modal.oncancel=e=>{if(busy)e.preventDefault()};
  amount.oninput=()=>{amount.value=amount.value.replace(/\s/g,'');preview()};
  start.oninput=end.oninput=product.onchange=preview;
  replace.onchange=()=>{apply.disabled=!replace.checked||!plan};
  rangeForm.onsubmit=async e=>{
    e.preventDefault();
    if(!plan||apply.disabled||busy)return;
    const session=epoch,payload=plan;
    busy=true;
    for(const el of rangeForm.elements)el.disabled=true;
    try{
      const result=await api('/api/ads/period',{method:'PUT',body:JSON.stringify(payload)});
      if(session!==epoch)return;
      update({rows:stats,ads:result.ads});
      day=payload.to;
      modal.close();
      await load();
    }catch(err){
      if(session!==epoch)return;
      if(err.status===409)await load();
      if(session===epoch)showError(err.message);
    }finally{
      if(session===epoch){
        busy=false;
        for(const el of rangeForm.elements)el.disabled=false;
        if(modal.open){
          const text=message.textContent;
          preview();showError(text);
        }
        render();
      }
    }
  };
  function reset(){
    historyRequest++;history.close();$('#ad-history-days').replaceChildren();
    modal.close();plan=null;
    for(const el of rangeForm.elements)el.disabled=false;
    epoch++;day=today();stats=[];error='';key='';busy=false;
    drafts.clear();saved.clear();$('#ad-items').replaceChildren();
  }
  return {render,update,rows,go,reset,get error(){return error}};
}
