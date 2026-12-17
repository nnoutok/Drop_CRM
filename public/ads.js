export function initAds({api,state,today,stamp,cash,escape,load}){
  const $=s=>document.querySelector(s);
  const form=$('#ad-form'),date=$('#ad-date'),save=$('#ad-save'),note=$('#ad-note');
  const shift=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  const drafts=new Map(),saved=new Map();
  const inputs=()=>[...form.querySelectorAll('input')];
  const cents=el=>Math.round(Number(el.value.replace(',','.'))*100);
  const price=(v,n)=>n&&v!=null?cash(Math.round(v/n)/100):'—';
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
    $('#ad-prev').disabled=day===date.min;
    $('#ad-today').setAttribute('aria-pressed',day===today());
    $('#ad-yesterday').setAttribute('aria-pressed',day===yesterday);
    const counts=new Map();
    for(const r of stats)if(r.day===day)counts.set(r.product_id,(counts.get(r.product_id)||0)+r.total);
    const values=saved.get(day)?.items||{},draft=drafts.get(day);
    const catalog=new Map(state.products.map(p=>[p.id,p.name]));
    for(const id of Object.keys(values))if(!catalog.has(id))catalog.set(id,'Видалений товар · '+id.slice(0,6));
    const next=JSON.stringify([day,version(),[...catalog],error,busy]);
    if(next!==key){
      key=next;
      $('#ad-items').innerHTML=[...catalog].map(([id,name])=>
        '<div class="ad-row"><strong>'+escape(name)+'</strong><label class="ad-money">'+
        '<input data-id="'+escape(id)+'" aria-label="Витрати на рекламу — '+escape(name)+'" inputmode="decimal" autocomplete="off" '+
        'pattern="[0-9]{1,9}([.,][0-9]{1,2})?" title="Введіть невід’ємну суму з точністю до копійок" placeholder="0,00"><span>₴</span></label>'+
        '<span class="ad-count"></span><span class="ad-price"></span></div>'
      ).join('')||'<p class="empty">Додайте товар у розділі «Товари», щоб внести витрати.</p>';
      for(const el of inputs()){
        const id=el.dataset.id;
        el.value=draft?.values.get(id)??(values[id]==null?'':String(values[id]/100).replace('.',','));
        el.disabled=busy||!!error;
      }
    }
    for(const el of inputs())el.closest('.ad-row').children[2].textContent=counts.get(el.dataset.id)||0;
    const other=[...counts].reduce((n,[id,count])=>catalog.has(id)?n:n+count,0);
    let extra=$('#ad-other');
    if(other&&!extra){
      extra=document.createElement('div');extra.id='ad-other';extra.className='ad-row';
      extra.innerHTML='<strong>Без прив’язки до товару</strong><span>—</span><span></span><span>—</span>';
      $('#ad-items').append(extra);
    }
    if(other)extra.children[2].textContent=other;
    else extra?.remove();
    totals();
  }
  function totals(){
    let sum=0,count=Number($('#ad-other')?.children[2].textContent||0),entered=false;
    for(const el of inputs()){
      const row=el.closest('.ad-row'),n=Number(row.children[2].textContent);
      const v=el.value&&el.validity.valid?cents(el):null;
      row.lastElementChild.textContent=price(v,n);
      count+=n;sum+=v||0;entered||=v!=null;
    }
    $('#ad-spent').textContent=error?'—':cash(sum/100);
    $('#ad-leads').textContent=count;
    $('#ad-average').textContent=price(entered&&!error?sum:null,count);
    const draft=drafts.get(day),conflict=draft&&draft.version!==version();
    save.disabled=busy||!!error||!draft||!!conflict;
    $('#ad-reset').hidden=!conflict||busy;
    note.dataset.state=error||conflict?'error':busy?'busy':draft?'draft':saved.has(day)?'saved':'';
    note.textContent=error||(busy?'Зберігаємо…':conflict?'Витрати змінено на іншому пристрої. Завантаження замінить чернетку.':
      draft?'Є незбережені зміни':saved.has(day)?'Збережено · '+stamp(day):'');
  }
  form.oninput=()=>{
    drafts.set(day,{version:drafts.get(day)?.version??version(),values:new Map(inputs().map(el=>[el.dataset.id,el.value]))});
    totals();
  };
  form.onkeydown=e=>{
    if(e.key!=='Enter'||e.target.tagName!=='INPUT')return;
    const list=inputs(),next=list[list.indexOf(e.target)+1];
    if(next){e.preventDefault();next.focus();next.select()}
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(save.disabled)return;
    const target=day,session=epoch;
    const items=Object.fromEntries(inputs().filter(el=>el.value).map(el=>[el.dataset.id,cents(el)]));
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
  function reset(){
    epoch++;day=today();stats=[];error='';key='';busy=false;
    drafts.clear();saved.clear();$('#ad-items').replaceChildren();
  }
  return {render,update,rows,go,reset,get error(){return error}};
}
