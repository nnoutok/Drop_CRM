import {findCities,settlementName,settlementQuery,createDirectoryCache,branchOptions,branchProperties} from './directory.js';
import {initAds} from './ads.js';
import {leadPageSize,outcomeFor,deliveryDetail,deliveryGroups,daysAtBranch,refusalFee,summarize,payoutSummary,warehouseSummary,returnBalance} from './analytics.js';
import {initChecklist} from './checklist.js';
import {catalogCost,priceVariantsError} from './pricing.js';
(() => {
'use strict';
const $=s=>document.querySelector(s);
const state={queue:'new',page:1,total:0,leads:[],editing:null,demo:false,loaded:false,sequence:0,products:[],grouped:new Map(),view:"orders",tracking:false};
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function today(){
  const p=new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  return ['year','month','day'].map(k=>p.find(v=>v.type===k).value).join('-');
}
const dateDialog=$('#date-dialog'),dateForm=$('#date-form');
const presets=document.querySelectorAll('#date-form [data-period]');
const stamp=s=>s.split('-').reverse().join('.');
let period={key:'all'},fromReport=false,statsRows=[],orderOutcome='',draftOutcome='',draftPreset=null;
let analyticsOutcome='';
const isPayoutFilter=key=>key==='paid'||key==='unmarked';
const outcomeLabels={warehouse:'На складі без ТТН',outstanding:'Повернення до погашення',settled:'Погашені повернення',paid:'Виплачено',unmarked:'Не виплачено',received:'Відправлення отримано',post_refused:'Відмова від отримання',declined:'Відмова від отримання',on_way:'У дорозі',at_branch:'Прибуло у відділення',unclaimed:'Не забрали',other_return:'Інші повернення',review:'Потребують перевірки'};
const showReceived=$('#show-received'),showArrived=$('#show-arrived');
const canFilterOutcome=()=>state.view==='orders'&&state.queue==='completed'&&!fromReport;
const monthBar=$('#analytics-months');
const monthFormat=new Intl.DateTimeFormat('uk-UA',{month:'long',timeZone:'UTC'});
function monthRange(key){
  const now=today(),first=now.slice(0,7)+'-01';
  if(key==='current')return {from:first,to:now};
  const last=new Date(Date.parse(first)-86400000).toISOString().slice(0,10);
  return {from:last.slice(0,7)+'-01',to:last};
}
function showMonths(){
  monthBar.hidden=state.view!=='analytics';
  $('#payout-summary').hidden=monthBar.hidden;
  if(monthBar.hidden)return;
  for(const button of monthBar.children){
    const key=button.dataset.month,{from,to}=monthRange(key);
    const name=monthFormat.format(new Date(from));
    button.textContent=name[0].toUpperCase()+name.slice(1);
    button.title=stamp(from)+' – '+stamp(to);
    button.setAttribute('aria-pressed',String(period.key===key||
      period.key==='custom'&&period.from===from&&period.to===to));
  }
}
for(const button of monthBar.children)button.onclick=()=>{
  const key=button.getAttribute('aria-pressed')==='true'?'all':button.dataset.month;
  applyFilters(key,undefined,undefined,analyticsOutcome);
};
function selectedDates(selection=period){
  if(selection.key==='all')return null;
  if(['previous','current'].includes(selection.key))return monthRange(selection.key);
  if(selection.key==='custom')return {from:selection.from,to:selection.to};
  // Shift calendar dates, not local timestamps, across daylight saving changes.
  const to=today(),days=selection.key==='today'?1:Number(selection.key);
  const from=new Date(Date.parse(to)-(days-1)*86400000).toISOString().slice(0,10);
  return {from,to};
}
function query(){
  if(state.view!=='orders')return null;
  const dates=state.queue==='completed'||fromReport?selectedDates():null;
  let selection={[fromReport?'outcome':'status']:state.queue};
  if(canFilterOutcome()){
    if(showReceived.checked){
      const closedFilters={post_refused:'settled',received:'paid',paid:'paid'};
      selection={outcome:closedFilters[orderOutcome]||'closed'};
    }else{
      if(orderOutcome)selection={outcome:orderOutcome};
      selection.hidePaid='1';
    }
  }
  const query=$('#search').value.trim();
  const q=/^\+380[\d\s]+$/.test(query)?query.replace(/\s/g,''):query;
  return new URLSearchParams({...(dates||{scope:'all'}),...selection,q,page:String(state.page)});
}
function showPeriod(){
  showMonths();
  const orders=state.view==='orders',analytics=state.view==='analytics';
  const canFilter=analytics||(orders&&(state.queue==='completed'||fromReport));
  const dates=selectedDates(),filter=$('#pick-dates'),clear=$('#clear-period');
  $('.heading-tools').hidden=!orders&&!analytics&&state.view!=='settings';
  $('#delivery-toggles').hidden=!canFilterOutcome();
  showArrived.checked=orderOutcome==='at_branch';
  filter.hidden=!canFilter;
  const outcome=analytics?analyticsOutcome:canFilterOutcome()?orderOutcome:'';
  filter.classList.toggle('active',!!dates||!!outcome);
  clear.hidden=(!dates&&!outcome)||!canFilter;
  if(clear.hidden)return;
  const range=dates?(dates.from===dates.to?stamp(dates.from):stamp(dates.from)+' – '+stamp(dates.to)):'';
  const dateLabel=!dates?'':['custom','previous','current'].includes(period.key)?range:period.key==='today'?'Сьогодні':'Останні '+period.key+' днів';
  const label=[dateLabel,outcomeLabels[outcome]].filter(Boolean).join(' · ');
  $('#date-label').textContent=label;
  clear.setAttribute('aria-label','Скинути фільтри «'+label+'»');
  clear.title='Скинути фільтри';
}
function applyFilters(key,from,to,outcome=''){
  if(dateDialog.open)dateDialog.close();
  period={key,from,to};
  if(state.view==='analytics')analyticsOutcome=outcome;
  if(canFilterOutcome()){
    orderOutcome=outcome;
    if(outcome==='paid')showReceived.checked=true;
    if(['unmarked','on_way','at_branch'].includes(outcome))showReceived.checked=false;
  }
  showPeriod();
  renderAnalytics(statsRows);
  if(state.view==='orders')selectQueue(state.queue);
}
function deliveryFilter(row){
  return row.outcome==='post_refused'?'post_refused':row.detail||row.outcome;
}
function markDraft(){
  for(const button of presets)button.setAttribute('aria-pressed',String(button.dataset.period===draftPreset));
  const start=$('#date-from').value,end=$('#date-to').value;
  const range=draftPreset?selectedDates({key:draftPreset}):start||end?{from:start||end,to:end||start}:null;
  const counts={'':0};
  for(const row of statsRows){
    if(range&&(row.day<range.from||row.day>range.to))continue;
    if(canFilterOutcome()){
      const closed=Boolean(row.paid||row.settled);
      if(closed!==showReceived.checked){
        // These filters switch modes automatically.
        const key=row.paid?'paid':row.outcome==='received'?'unmarked':row.detail;
        if(['paid','unmarked','on_way','at_branch'].includes(key))counts[key]=(counts[key]||0)+row.total;
        continue;
      }
    }
    if(state.view==='analytics'||row.status==='completed'||row.settled)counts['']+=row.total;
    const key=deliveryFilter(row);
    counts[key]=(counts[key]||0)+row.total;
    if(key==='received'){
      counts.paid=(counts.paid||0)+(row.paid||0);
      counts.unmarked=(counts.unmarked||0)+row.total-(row.paid||0);
    }
  }
  for(const button of document.querySelectorAll('[data-outcome]')){
    const key=button.dataset.outcome;
    button.setAttribute('aria-pressed',String(key===draftOutcome||key==='received'&&isPayoutFilter(draftOutcome)));
    button.querySelector('b').textContent=counts[key]||0;
  }
}
for(const button of presets)button.onclick=()=>{
  draftPreset=button.dataset.period;
  $('#date-from').value='';$('#date-to').value='';
  $('#date-error').textContent='';markDraft();
};
for(const button of document.querySelectorAll('[data-outcome]'))button.onclick=()=>{
  const key=button.dataset.outcome;
  draftOutcome=isPayoutFilter(key)&&key===draftOutcome?'received':key;
  markDraft();
};
$('#pick-dates').onclick=()=>{
  draftPreset=['today','7','30','90'].includes(period.key)?period.key:null;
  draftOutcome=state.view==='analytics'?analyticsOutcome:canFilterOutcome()?orderOutcome:'';
  $('#outcome-filter').hidden=state.view!=='analytics'&&!canFilterOutcome();
  const dates=draftPreset?null:selectedDates();
  $('#date-from').value=dates?.from||'';
  $('#date-to').value=dates?.from===dates?.to?'':dates.to;
  markDraft();
  $('#date-error').textContent='';
  dateDialog.showModal();
};
$('#close-dates').onclick=()=>dateDialog.close();
$('#reset-dates').onclick=()=>applyFilters('all');
$('#clear-period').onclick=()=>{
  applyFilters('all');
  $('#pick-dates').focus();
};
dateForm.oninput=e=>{
  if(!e.target.matches('input[type=date]'))return;
  $('#date-error').textContent='';
  draftPreset=null;markDraft();
};
dateForm.onsubmit=e=>{
  e.preventDefault();
  if(draftPreset)return applyFilters(draftPreset,undefined,undefined,draftOutcome);
  const start=$('#date-from').value,end=$('#date-to').value;
  const from=start||end,to=end||start;
  const error=$('#date-error');
  if(!from)return applyFilters('all',undefined,undefined,draftOutcome);
  else if(from>to)error.textContent='Дата «До» має бути не раніше за дату «Від».';
  else if(Date.parse(to)-Date.parse(from)>365*86400000)error.textContent='Оберіть період до 366 днів включно.';
  else return applyFilters('custom',from,to,draftOutcome);
  $(from?'#date-to':'#date-from').focus();
};
async function api(path,options={}){
  let res;
  try{res=await fetch(path,{...options,headers:{'Content-Type':'application/json',...options.headers},credentials:'same-origin',signal:options.signal||AbortSignal.timeout(20000)});}
  catch{throw Error('Немає зв’язку із сервером. Спробуйте ще раз.');}
  const data=await res.json();
  if(!res.ok){
    if(res.status===401&&path!=='/api/login')showLogin();
    const error=new Error(data.message||'Не вдалося виконати дію.');
    error.status=res.status;error.code=data.code;
    throw error;
  }
  if(options.method && options.method!=='GET' && /^\/api\/leads(?:\/|$)/.test(path))resetLists();
  return data;
}
const post=(path,value)=>api(path,{method:'POST',body:JSON.stringify(value)});
const siteForm=$('#site-form'),siteList=$('#site-list'),siteMessage=$('#site-msg');
let siteLoading=false;
const healthResults=new Map();
const healthLabels={ready:'Сайт і форма доступні',form:'Форма недоступна',offline:'Сайт недоступний',timeout:'Сайт не відповів',unknown:'Не вдалося перевірити'};
function paintHealth(){
  for(const node of siteList.querySelectorAll('.site-health')){
    const entry=healthResults.get(node.dataset.origin);
    const status=entry?.status||'pending';
    const time=entry?.time?' · '+new Date(entry.time).toLocaleTimeString('uk-UA'):'';
    node.dataset.status=status;
    node.textContent=(healthLabels[status]||'Перевіряємо сайт…')+time;
  }
}
async function checkHealth(origin,force=false){
  const last=healthResults.get(origin);
  if(last&&(!last.time||(!force&&Date.now()-last.time<60000)))return;
  const entry={};
  healthResults.set(origin,entry);
  paintHealth();
  try{
    const result=await api('/api/sites/health?origin='+encodeURIComponent(origin),{signal:AbortSignal.timeout(25000)});
    entry.status=result.status;
  }catch{entry.status='unknown';}
  entry.time=Date.now();
  if(healthResults.get(origin)===entry)paintHealth();
}
function refreshHealth(){
  if(state.view!=='settings'||!active())return;
  for(const site of siteItems)checkHealth(site.origin);
}
let siteItems=[],siteSequence=0,siteBusy=false,siteRetry='',siteMarkup='',siteLoadError=false;
function saySite(message,kind=''){
  siteMessage.textContent=message;
  siteMessage.className=kind;
}
function resetSites(){
  healthResults.clear();
  ++siteSequence;siteLoading=false;siteList.removeAttribute('aria-busy');
  siteItems=[];siteBusy=false;siteRetry='';siteMarkup='';siteLoadError=false;
  siteList.replaceChildren();siteForm.reset();saySite('');
  toggleSiteControls(false);
}
function toggleSiteControls(disabled){
  for(const node of document.querySelectorAll('#site-card button,#site-card input'))node.disabled=disabled;
}
function drawSites(){
  const counts=new Map();
  for(const row of statsRows){
    const info=counts.get(row.source)||{total:0,day:''};
    info.total+=Number(row.total);
    if(row.day>info.day)info.day=row.day;
    counts.set(row.source,info);
  }
  const html=siteItems.map((site,i)=>{
    const info=counts.get(site.source);
    const summary=info?'<b>Заявок: '+info.total+'</b><span>Остання '+escape(stamp(info.day))+'</span>':'Заявок ще немає';
    const action=(key,name)=>'<button type="button" class="secondary" data-site="'+i+'" data-action="'+key+'">'+name+'</button>';
    return '<div class="site-row"><div class="site-data">'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><circle cx="12" cy="12" r="9"/><ellipse cx="12" cy="12" rx="4" ry="9"/><path d="M3 12h18"/></svg>'+
      '<div><strong>'+escape(site.name)+'</strong><small>'+escape(site.origin)+'</small>'+
      '<span class="site-health" data-origin="'+escape(site.origin)+'"></span></div></div>'+
      '<span class="site-badge'+(site.enabled?'':' paused')+'">'+(site.enabled?'CRM увімкнено':'CRM на паузі')+'</span>'+
      '<div class="site-summary">'+summary+'</div>'+
      '<div class="site-actions">'+action('check','Перевірити')+
      (site.enabled?action('pause','Призупинити'):action('resume','Відновити'))+
      '<button type="button" class="secondary" data-site="'+i+'" data-action="delete" title="Видалити підключення" aria-label="Видалити підключення '+escape(site.origin)+'">'+
      trashIcon+'</button>'+
      (siteRetry===site.origin?action('reconnect','Підключити повторно'):'')+'</div></div>';
  }).join('')||'<p>Підключених лендінгів ще немає.</p>';
  if(html!==siteMarkup){siteList.innerHTML=html;siteMarkup=html;}
  paintHealth();
  refreshHealth();
}
async function refreshSites(){
  if(!state.loaded||siteLoading||siteBusy)return;
  const seq=++siteSequence,importAtStart=importSequence;
  siteLoading=true;
  siteList.setAttribute('aria-busy','true');
  try{
    const data=await api('/api/sites');
    if(seq!==siteSequence)return;
    siteItems=data.sites;
    for(const origin of healthResults.keys())if(!siteItems.some(s=>s.origin===origin))healthResults.delete(origin);
    if(data.links&&importSequence===importAtStart&&!importButton.disabled){
      productLinks=data.links;
      if(state.products.length)renderCatalog();
    }
    if(siteLoadError||!siteMarkup)saySite('');
    siteLoadError=false;
    drawSites();
  }catch(e){
    if(seq!==siteSequence)return;
    siteLoadError=true;
    saySite(e.message,'error');
  }finally{
    if(seq===siteSequence){siteLoading=false;siteList.removeAttribute('aria-busy');}
  }
}
async function manageSite(action,site){
  if(siteBusy||!state.loaded)return;
  if(action==='check'&&site)checkHealth(site.origin,true);
  if(action==='delete'&&!window.confirm('Видалити підключення '+site.origin+' з CRM?\n\nНові заявки з цього сайту перестануть надходити в CRM. Сам сайт, попередні заявки, замовлення й товари залишаться.'))return;
  if(action==='reconnect'&&!window.confirm('Замінити ключ і ввімкнути передачу з '+site.origin+'? Переконайтеся, що це ваш сайт.'))return;
  const seq=++siteSequence;
  siteLoading=false;siteList.removeAttribute('aria-busy');
  siteBusy=true;toggleSiteControls(true);
  const input=site?{url:site.origin,version:site.version}:{url:$('#site-url').value.trim()};
  saySite(action==='delete'?'Видаляємо підключення…':action==='pause'?'Призупиняємо передачу…':'Перевіряємо підключення…');
  try{
    const {site:saved,catalog}=await post('/api/sites',{...input,action});
    if(seq!==siteSequence)return;
    siteItems=siteItems.filter(x=>x.origin!==saved.origin);
    if(action==='delete')healthResults.delete(saved.origin);
    if(action!=='delete')siteItems.push(saved);
    siteRetry='';siteLoadError=false;
    if(action==='connect')siteForm.reset();
    if(catalog?.error){
      saySite(saved.origin+' · Імпорт товару не вдався. '+catalog.error,'error');
    }else{
      if(catalog?.name)requestSync();
      if(action==='reconnect')saySite((state.demo?'Демо · ':'')+saved.origin+' · Ключ оновлено. Передачу нових заявок у CRM увімкнено.','done');
      else saySite('');
    }
    drawSites();
  }catch(e){
    if(seq!==siteSequence)return;
    if(action==='connect'&&e.code==='SITE_EXISTS'){
      saySite('');
      siteForm.reset();
      requestSync();
      return;
    }
    saySite(e.message,'error');
    if(site&&e.status===409&&e.message.includes('Ключ сайту змінився')){
      siteRetry=site.origin;drawSites();
    }
  }finally{
    if(seq===siteSequence){siteBusy=false;toggleSiteControls(false);}
  }
}
siteForm.addEventListener('submit',e=>{e.preventDefault();manageSite('connect');});
siteList.addEventListener('click',e=>{
  const button=e.target.closest('button[data-site]');
  if(button)manageSite(button.dataset.action,siteItems[Number(button.dataset.site)]);
});
function showLogin(){
  callSequence++;clearTimeout(callTimer);seenCalls.clear();calls=[];$('#calls-bar').hidden=true;callsMarkup='';$('#calls-list').replaceChildren();toggleCalls(false);
  hideScreenHint();
  hideComment();
  recipientPopup.close();
  retrySequence++;clearTimeout(retryTimer);retryTimer=null;retryRunning=false;$('#retry-bar').hidden=true;
  ads.reset();
  checklistController?.dispose();checklistController=null;
  resetSites();resetLists();
  stopSync();syncing=false;clearTimeout(timer);
  lastQuery=null;state.loaded=false;state.sequence++;$('#workspace').hidden=true;$('#account').hidden=true;$('#login').hidden=false;$('#loading').hidden=true;
  $('#rows').replaceChildren();state.leads=[];state.products=[];state.grouped.clear();
  if(productDialog.open)productDialog.close();
  if(deleteDialog.open)deleteDialog.close();
  if(mergeDialog.open)mergeDialog.close();
  if(dateDialog.open)dateDialog.close();
  if(quickTtn.open)quickTtn.close();
  period={key:'all'};fromReport=false;statsRows=[];orderOutcome='';analyticsOutcome='';
  ++importSequence;productLinks=[];importButton.disabled=false;importStatus.textContent='';
  showReceived.checked=false;
  form.reset();productForm.reset();$('#search').value='';$('#find-product').value='';state.queue='new';state.page=1;
  $('#sales-report').replaceChildren();$('#products').replaceChildren();$('#lead-info').replaceChildren();
  state.editing=null;state.productEditing=null;menu(false);
  if($('#lead-dialog').open)$('#lead-dialog').close();
}
function showWorkspace(s){
  state.demo=s.demo;
  isPreview=s.preview===true||location.protocol==='file:';
  checklistController?.dispose();
  checklistController=initChecklist($('#checklist'),isPreview?{}:{
    request:(method,data)=>api('/api/checklist',{method,...(data?{body:JSON.stringify(data)}:{})})
  });
  importButton.hidden=state.demo&&!isPreview;
  syncStatus('Оновлення…',true);
  $('#loading').hidden=true;$('#login').hidden=true;$('#workspace').hidden=false;$('#account').hidden=false;
  $('#username-label').textContent=s.username||'Адміністратор';$('#demo').hidden=!s.demo;$('#logout').hidden=s.demo;state.loaded=true;selectView(isPreview?"analytics":"orders");startSync();load();
  refreshSites();syncTrackingInterval();
  warmQueue('completed');
  if(isPreview)warmQueue('new');
}
const listTitles = { new:'Нові заявки', completed:'Замовлення', processing:'Заявки в роботі', cancelled:'Не замовили', post_refused:'Відмови й повернення',
  received:'Завершені замовлення',transit:'Замовлення в процесі',pending:'Без підтвердження відправлення','':'Усі заявки' };
const moving = new Set();
let messageTimer, lastQuery;
function selectQueue(status){
  state.queue=status;
  state.page=1;
  clearTimeout(timer);
  load();
}
function showMoveMessage(text,status){
  const message=$('#move-message');
  message.classList.toggle('declined',status==='cancelled'||status==='post_refused');
  clearTimeout(messageTimer);
  message.textContent=text;
  messageTimer=setTimeout(()=>{message.textContent='';},4500);
}
function quickAction(lead){
  const button=(status,style,label)=>
    '<button type="button" class="secondary '+style+'" data-change="'+escape(lead.id)+'" data-next="'+status+'" '+
    'aria-label="'+label+' — '+escape(lead.name)+'"'+(moving.has(lead.id)?' disabled':'')+'>'+label+'</button>';
  if(lead.status==='completed')return '';
  if(lead.status==='post_refused')return button('completed','return','Повернути в замовлення');
  if(lead.status==='cancelled')return button('new','return','Повернути в нові');
  return button('completed','finish','Замовив')+button('cancelled','decline','Не замовив');
}
const editIcon='<svg aria-hidden="true" focusable="false" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+
  '<path d="M14.8 5.2 18.6 9M3 21l4.8-1 12.6-12.6a2.7 2.7 0 0 0-3.8-3.8L4 16.2 3 21Z"/></svg>';
function historyBadges(history){
  if(!history)return '';
  const items=[['declined','Відмови','risk'],['unclaimed','Не забрано','risk'],['other_return','Інші повернення','review'],['cancelled','Не замовив','review'],['received','Отримано','success']];
  const badges=items.filter(([key])=>history[key]>0).map(([key,label,tone])=>
    '<span class="buyer-'+tone+'">'+label+' · '+numbers.format(history[key])+'</span>').join('');
  return badges?'<div class="buyer-badges" title="Попередні заявки за телефоном покупця">'+badges+'</div>':'';
}
function formatPhone(phone){
  const raw=String(phone??''),digits=raw.replace(/[\s()+.-]/g,'');
  if(!/^(?:380|0)\d{0,9}$/.test(digits))return raw;
  const local=digits.startsWith('0'),number=digits.slice(local?1:3);
  const prefix=local&&number.length<9?'0':'+380 ';
  return (prefix+number.replace(/^(\d{0,2})(\d{0,3})(\d{0,2})(\d{0,2})$/,'$1 $2 $3 $4')).trim();
}
const copyIcon='<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/></svg>';
async function copyPhone(button){
  const link=button.previousElementSibling;
  const phone=link.getAttribute('href').slice(4).replace(/\s/g,'');
  return copyValue(button,link,phone);
}
async function copyValue(button,source,text){
  const title=button.dataset.copyTitle??=button.title;
  try{
    await navigator.clipboard.writeText(text);
    button.classList.add('copied');
    button.textContent='✓';
    button.title='Скопійовано';
  }catch{
    source.hidden=false;
    const selection=window.getSelection(),node=source.firstChild;
    const start=node?.nodeType===Node.TEXT_NODE?node.data.indexOf(text):-1;
    if(start>=0)selection.setBaseAndExtent(node,start,node,start+text.length);
    else selection.selectAllChildren(source);
    button.textContent='!';
    button.title='Скопіюйте виділений текст вручну';
  }
  button.setAttribute('aria-label',button.title);
  clearTimeout(button.restoreTimer);
  button.restoreTimer=setTimeout(()=>{
    button.classList.remove('copied');
    button.innerHTML=copyIcon;
    button.title=title;
    button.setAttribute('aria-label',title);
  },1600);
}
const commentPopup=document.createElement('div');
commentPopup.id='comment-popup';
commentPopup.hidden=true;
commentPopup.setAttribute('role','tooltip');
document.body.append(commentPopup);
let commentButton,commentTimer;
function hideComment(){
  clearTimeout(commentTimer);
  commentButton?.removeAttribute('aria-describedby');
  commentButton=null;
  commentPopup.hidden=true;
  commentPopup.replaceChildren();
}
const infoIcon='<svg width="25" height="25" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">'+
    '<circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.5"/>'+
    '<circle cx="13.5" cy="6.8" r="1.9"/><path d="M8.5 11.2Q10.3 9 12.4 9C14.1 9 14.7 10 14.1 12L12.7 16.3Q12.3 18 15.1 15.6L15.6 16.2Q13.5 19.1 11 19.1C9.2 19.1 8.7 18 9.3 16L10.7 11.7Q11.1 10.1 9 11.8Z"/></svg>';
const screenInfo=$('#screen-info'),screenHint=$('#screen-hint');
screenInfo.innerHTML=infoIcon;
const commentTip=['Коментар','Збережіть коментар у картці. Наведіть курсор на значок повідомлення ліворуч від олівця або торкніться його на телефоні. Після отримання посилки значок зникне, а текст залишиться в картці.'];
const settlementTip=['Погасити повернення','Коли дропер утримав гроші або ви повернули їх окремо, поставте галочку біля кожної відповідної відмови. Сума перейде в «Погашено». Щоб скасувати, натисніть галочку тричі. Заміна ТТН або товару скидає позначку.'];
const historyTip=['Історія за телефоном','Під номером покупця та в картці видно результати попередніх заявок з усіх лендінгів незалежно від фільтрів. «Не замовив · 2» означає, що дві попередні заявки за цим номером позначили «Не замовив». Поточна заявка до підрахунку не входить. Отримані посилки, відмови на пошті, незабрані посилки й інші повернення рахуються окремо. Мітки не блокують дій.'];
const quantityTip=['Кількість товару','Натисніть олівець і змініть «Шт.» від 1 до 999. CRM перерахує продаж за ціною одиниці в заявці, закупівлю та різницю. За потреби виправте «Продаж, разом» і натисніть «Зберегти». Від двох одиниць біля товару з’явиться помаранчева мітка. Заявка залишиться одна.'];
const callTip=['Передзвонити','При вході CRM нагадує про посилки, які чекають на отримання два календарні дні або довше. Щоб знову відкрити нагадування, натисніть «Передзвонити» над списком заявок або замовлень. Натисніть номер для дзвінка. «Зроблено» прибирає нагадування для цієї ТТН, а «Нагадати через 2 години» відкладає його, якщо посилка ще чекає. Хрестик закриває вікно без змін. Фільтри не обмежують список нагадувань.'];
const recipientTip=['Дані отримувача','Покупець і отримувач можуть бути різними людьми. Введіть від двох літер міста чи села. Для «Камянець» CRM також перевірить «Кам’янець»; різні апострофи й тире розпізнаються однаково. Можна вставити «с. Іванівка, Одеська обл.» — пошук візьме назву без типу, району й області. Звірте область і район та виберіть результат мишею або стрілками й Enter. Потім знайдіть відділення за номером чи адресою. Зміна міста очищає попереднє відділення. Поверніться в поле міста, щоб знову відкрити підказки. Успішні результати міст і відділень запам’ятовуються на 5 хвилин. Якщо нічого не знайдено, скоротіть назву; якщо пошук недоступний, натисніть «Повторити пошук» або Enter. Можна ввести адресу вручну й зберегти. Якщо сервер не відповідає, CRM спробує звернутися до довідника напряму. У демоверсії є лише приклади, зокрема Кам’янець-Подільський, Королево та Київ.'];
const arrivalTip=['Днів у відділенні','CRM рахує календарні дні від першого підтвердження прибуття за київським часом. У день прибуття цифри немає, наступного дня праворуч від статусу з’являється 1. Коли посилка чекає два дні або довше, статус і кількість днів стають червоними. Позначка «Зроблено» й відкладення дзвінка не змінюють колір. Наведіть курсор на цифру, щоб побачити дату прибуття за даними CRM. Якщо дата невідома, цифри немає. Після отримання чи повернення посилки лічильник зникає.'];
const recipientPhoneTip=['Телефон отримувача','Якщо номер збігається з номером покупця, поставте галочку «Із заявки» праворуч у полі телефону отримувача. У новій заявці спочатку введіть повний номер покупця. Поки галочка активна, зміни номера покупця переносяться в це поле. Зніміть галочку до збереження, щоб повернути попереднє значення, або введіть інший номер вручну — галочка зніметься автоматично. Натисніть «Зберегти».'];
const variantTip=['Варіант товару','Якщо в товару кілька цін, CRM ділить суму з лендінгу на кількість і підставляє закупівлю за точним збігом. Без збігу введіть закупівлю вручну. У картці виберіть «Варіант товару», щоб змінити продаж і закупівлю разом. Для виправлення лише закупівлі натисніть «Взяти з каталогу», якщо ціни відрізняються, і збережіть заявку.'];
const screenTips={
  mobile:['На телефоні','Переходьте між заявками, замовленнями, рекламою й аналітикою на нижній панелі. Цифра біля «Заявки» показує кількість нових заявок. У «Ще» відкриваються товари, чеклист і налаштування.'],
  new:[
    callTip,
    quantityTip,
    variantTip,
    historyTip,
    ['Картка на телефоні','Поруч із телефоном натисніть олівець для редагування. Якщо є дані отримувача або коментар, тут також з’являться ⓘ і значок повідомлення. Унизу картки виберіть «Замовив» або «Не замовив».'],
    ['Ручна перевірка','У новій заявці введіть повний номер покупця. Ще до збереження CRM покаже історію за номером, зокрема скільки разів покупець залишав заявку, але не замовив.'],
    commentTip,
    ['Пошук і створення','Заявки з підключених лендінгів з’являються автоматично. Шукайте за ім’ям, телефоном, товаром або ТТН. Введіть прізвище або його частину. CRM перевірить контакт покупця й поле «ПІБ отримувача» без урахування регістру. Для ТТН введіть повний номер або останні 4 цифри. Пошук враховує вибрані фільтри. Для замовлення з іншого джерела натисніть «Нова заявка».'],
    ['Контакти','Натисніть номер для дзвінка або значок поруч, щоб скопіювати його. Олівець відкриває картку з товаром, джерелом, рекламними мітками та коментарем.'],
    recipientPhoneTip,
    recipientTip,
    ['Копіювати замовлення','Натисніть ⓘ біля олівця, потім значок копіювання біля ×. Отримаєте сім рядків — ПІБ, телефон без пробілів, населений пункт з областю, відділення у форматі «Відділення №1», деталі товару із заявки (артикул і розмір), «Спосіб оплати Наложений Платіж» і суму продажу за всі одиниці. Замість відсутніх даних буде «—». Галочка підтверджує копіювання.'],
    ['Копіювати окреме поле','Натисніть значок біля потрібного значення. Для міста скопіюється лише назва без типу, району й області, для відділення — повна адреса. Закрийте вікно хрестиком ×.'],
    ['Після дзвінка','«Замовив» переносить заявку в «Замовлення». «Не замовив» залишає її в аналітиці без витрат на повернення. Якщо рішення ще немає, виберіть у картці «У роботі».'],
    ['Тестові заявки','Дія «Видалити як тестову» доступна для кожної збереженої заявки. Після підтвердження запис назавжди зникне зі списків і звітів. Повідомлення в Telegram залишиться.']
  ],
  completed:[
    callTip,
    arrivalTip,
    quantityTip,
    variantTip,
    historyTip,
    settlementTip,
    commentTip,
    recipientPhoneTip,
    recipientTip,
    ['Знайти замовлення','Шукайте за ім’ям, телефоном, товаром або ТТН. Введіть прізвище або його частину. CRM перевірить контакт покупця й поле «ПІБ отримувача» без урахування регістру. Для ТТН введіть повний номер або останні 4 цифри. Пошук враховує вибрані фільтри. У фільтрах оберіть дати надходження заявок, статус доставки чи виплати. «Усі» показує також замовлення без підтвердженого статусу.'],
    ['Отримано','Увімкніть «Отримано», щоб бачити лише оплачені замовлення й погашені повернення. Це вимикає «Прибуло». Зніміть галочку, щоб повернутися до решти замовлень. «Виплачено» вмикає галочку, а «Не виплачено», «У дорозі» та «Прибуло у відділення» вимикають її. Фільтр відмов працює в обох списках.'],
    ['Прибуло','Праворуч від «Отримано» увімкніть «Прибуло», щоб побачити посилки, які за даними Нової пошти прибули у відділення або поштомат і ще чекають на отримання. «Отримано» при цьому вимикається. Пошук і вибрані дати продовжують діяти; для всіх прибулих посилок очистьте пошук і виберіть усі дати. Зніміть галочку, щоб повернутися до решти замовлень. «Прибуло» синхронізується зі статусом «Прибуло у відділення» у фільтрах. Вибір іншого статусу або скидання фільтрів знімає галочку.'],
    ['Нова заявка','Для ручного створення заявки натисніть «+ Нова заявка». На вузькому екрані це кнопка «+» праворуч від пошуку.'],
    ['Додати ТТН','Для замовлення без ТТН скопіюйте номер і натисніть маленьку кнопку з іконкою буфера праворуч від «Немає ТТН» у тому самому рядку. Підказка при наведенні — «Вставити ТТН з буфера». Відкриється коротке вікно з номером із буфера: перевірте замовлення й 14 цифр, потім натисніть «Зберегти ТТН». Пробіли та дефіси при вставленні прибираються. Якщо браузер не дає доступу до буфера, вставте номер у поле через Ctrl+V, ⌘V або меню «Вставити». «Немає ТТН» відкриває це вікно для ручного введення. Після збереження кнопки вставлення зникнуть, а замовлення зникне з «Маржі на складі». У картці можна перевірити статус вручну. Заміна номера скине позначку виплати.'],
    ['Доставка','«У дорозі» охоплює й створені накладні. «Прибуло у відділення» означає, що клієнт ще не забрав посилку. Продаж зараховується після підтвердження отримання.'],
    ['Відмови','Відмови, незабрані відправлення й повернення входять до одного фільтра. CRM віднімає вартість повернення один раз за посилку. Суперечливі статуси потребують перевірки.'],
    ['Помилки оновлення','Сервер перевіряє активні ТТН за розкладом. Після підтвердженого отримання автоматичні перевірки припиняються. «Оновити» повторює перевірку ТТН із помилками по черзі.'],
    ['Виплата дропера','Для отриманої посилки поставте галочку, коли дропер переказав гроші. Щоб зняти її, натисніть тричі поспіль. Галочка переносить маржу між групами виплат і не змінює прибутку.']
  ],
  catalog:[
    ['Картка товару','Знайдіть товар за назвою, відкрийте олівцем або створіть новий. Укажіть ціну продажу та закупівлі за одну штуку, а вартість повернення — за посилку.'],
    ['Кілька цін на лендінгу','Залиште першу пару цін у верхніх полях. Натисніть «+ Додати варіант» для кожної іншої ціни продажу, вкажіть її закупівлю за штуку й збережіть товар. Приберіть зайвий рядок значком кошика. У таблиці видно основні ціни та кількість варіантів.'],
    ['Як CRM вибирає закупівлю','Для однієї штуки за 2 000 грн діє ціна 2 000, для двох за ту саму суму — 1 000 за штуку. Ціни продажу мають бути унікальними в межах картки. Якщо є варіанти, а точного збігу немає, закупівля в новій заявці залишиться порожньою. Без варіантів діє одна закупівля.'],
    ['Імпорт із сайтів','Імпорт додає відсутні товари з активних лендінгів. Після імпорту перевірте назву, ціну й заповніть закупівлю, щоб CRM могла порахувати маржу.'],
    ['Ціни та продажі','Різниця за штуку дорівнює ціні продажу мінус закупівля. У заявці зберігаються її власні ціни. Зміна картки не переписує старі продажі.'],
    ['Підсумки за весь час','«Продано» рахує одиниці отриманих товарів. Прибуток враховує їхню маржу, витрати на повернення та рекламу товару.'],
    ['Об’єднання','Для одного товару з різних сайтів виберіть основну картку й дублікат. Заздалегідь внесіть потрібні варіанти в основну картку. Ціни дубліката не переносяться. Заявки та сайти перейдуть до основної картки, рекламні суми за однакові дати додадуться.'],
    ['Видалення','Старі заявки й ціни залишаться у звітах. Щоб історія дубліката перейшла до іншого товару, спочатку об’єднайте картки.']
  ],
  ads:[
    ['Вибір дня','Перемикайте день стрілками, календарем або кнопками «Сьогодні» й «Вчора». Показники вгорі стосуються вибраного дня.'],
    ['Додати витрати','Уведіть додаткову суму біля товару й натисніть «Зберегти витрати». Якщо вже збережено 300 грн і додати 50 грн, за день буде 350 грн.'],
    ['Виправити суму','Натисніть «Редагувати» під товаром і введіть повну суму за день. Щоб відмовитися від незбережених правок, завантажте збережені дані.'],
    ['За період','Виберіть товар, дати й загальну суму. CRM розподілить її між днями включно, залишкові копійки додасть до перших днів. Перевірте «Було» й «Буде». Після підтвердження нові суми замінять попередні.'],
    ['Ціна заявки','Денні витрати діляться на кількість заявок за цей день. Для окремого товару беруться його витрати й заявки. Якщо заявок немає, ціна не розраховується.'],
    ['Історія витрат','Натисніть годинник, щоб переглянути витрати товару за датами й зміни сум. Колонка «Витрати за весь час» охоплює всі дати. Реклама зменшує чистий прибуток.']
  ],
  analytics:[
    callTip,
    ['Динаміка заявок','Висота стовпчика та число над ним показують усі заявки за датою надходження. Зелена частина показує, скільки з них мають статус «Замовив», навіть без ТТН. Якщо замовили 8 із 10, зеленим буде 80% стовпчика. Для дуже малої частки число стоїть під стовпчиком. За період понад 31 день заявки згруповано за кілька днів.'],
    ['Період','Зліва — минулий місяць, справа — поточний до сьогодні. Повторне натискання знімає вибір місяця. У фільтрі можна задати власні дати й статус. Заявки відбираються за датою надходження, реклама — за датою витрат.'],
    ['Повна маржа','У «Продажах за товарами» для кожного товару додаються виплачена й невиплачена маржа отриманих посилок, маржа в процесі та маржа на складі. Враховуються вибрані дати й статус. Реклама й повернення не віднімаються. Якщо бракує цін, замість суми буде «—».'],
    ['Виплати','Угорі показано кількість і маржу отриманих посилок за період. З галочкою — виплачено, без неї — не виплачено. Фільтр статусу не змінює ці суми й маржу на складі.'],
    ['Як рахується маржа','Від суми продажу віднімається закупівля за штуку із заявки, помножена на кількість. Варіанти одного товару входять у спільний підсумок зі своїми закупівлями. Якщо в заявці бракує закупівлі, відкрийте її, вкажіть ціну й збережіть. Зміни цін у каталозі не перераховують старі заявки.'],
    ['Борг дроперу','Картка показує лише непогашені витрати за відмови й повернення за вибраний період незалежно від фільтра статусів. Натисніть суму й поставте галочку біля кожної посилки, за яку вже розрахувалися. Борг зменшиться, прибуток не зміниться. Усі повернення доступні через «Заявки» → «Відмови й повернення».'],
    ['Чистий прибуток','Маржа отриманих посилок мінус витрати на рекламу та повернення. Без фільтра статусів це сума обох груп виплат мінус ці витрати. Галочки не змінюють прибутку.'],
    ['Фільтри','Статус звужує вибір заявок у звіті. Реклама залишається за весь вибраний період. Для звірки з верхніми підсумками скиньте фільтр статусу.'],
    ['Маржа на складі','Угорі натисніть «Маржа на складі», щоб відкрити замовлення зі статусом «Замовив» без ТТН. Після додавання номера вони зникнуть із цієї групи.'],
    ['Маржа в процесі','Це очікувана маржа посилок у дорозі та у відділенні. До чистого прибутку вона потрапить після отримання. За відмову чи повернення віднімається один тариф за посилку.'],
    ['Результати заявок','Натисніть «Заявки», щоб побачити розподіл. Частки рахуються серед отриманих, у процесі, тих, хто не замовив, і відмов на пошті. Нові, у роботі й без підтвердження показані окремо.'],
    ['Деталі звіту','Натисніть показник, щоб перейти до відповідного списку. Графік показує надходження заявок, джерела групуються за назвою лендінгу, а таблиця внизу розкладає результат за товарами.']
  ],
  checklist:[
    ['Підготовка до запуску','Проходьте перевірки по черзі. Натискайте на пункт або галочку, коли його виконано. Лічильник і смуга прогресу показують, скільки пунктів готово.'],
    ['Змінити список','Унизу введіть назву нового пункту й натисніть «Додати пункт». Олівець змінює назву, а стрілки переміщують пункт вище або нижче.'],
    ['Видалення','Кошик прибирає пункт зі списку. Якщо натиснули помилково, скористайтеся кнопкою «Скасувати видалення», поки вона доступна.'],
    ['Новий запуск','«Зняти всі позначки» очищає стан виконання й залишає самі пункти для наступної перевірки.'],
    ['Збереження','Зміни зберігаються автоматично. Якщо з’явилося попередження, перевірте стан збереження й повторіть завантаження.']
  ],
  settings:[
    ['Підключити лендінг','Вставте адресу сайту та натисніть «Підключити». Для зв’язку з CRM на лендінгу має бути налаштований серверний модуль приймання заявок.'],
    ['Асортимент на лендінгу','Після підключення відкрийте «Товари» й додайте варіанти з різними цінами в картку товару. Для підбору закупівлі лендінг має передавати суму за один вид товару та його кількість.'],
    ['Перевірити доступність','Зелена точка означає, що сторінка й форма пройшли перевірку. Біля червоної вказано причину. Час поруч показує останню перевірку. Кнопка «Перевірити» запускає її вручну без створення заявки.'],
    ['Передача в CRM','Пауза зупиняє передачу нових заявок у CRM. Сайт і його Telegram працюють окремо. Зелена точка не підтверджує доставку повідомлень у Telegram.'],
    ['Зміна адреси','Видалення підключення зберігає попередні заявки та аналітику. Після підключення нової адреси перевірте прив’язку товару. Дублікати можна об’єднати в «Товарах».'],
    ['Нова пошта','Інтервал визначає частоту перевірки активних ТТН сервером. Вкладку можна закрити. Якщо сповіщення налаштовані, CRM надсилає повідомлення про перехід у статус отримання.'],
    ['Резервна перевірка','Це частота додаткового оновлення даних у відкритій CRM. Вона не змінює розклад запитів до Нової пошти.']
  ],
  report:[
    callTip,
    arrivalTip,
    quantityTip,
    variantTip,
    historyTip,
    settlementTip,
    commentTip,
    ['Борг дроперу','Після погашення посилка зникає зі списку боргів. Щоб скасувати погашення, відкрийте в аналітиці «Заявки» → «Відмови й повернення» і тричі натисніть галочку.'],
    ['На складі без ТТН','В аналітиці натисніть «Маржа на складі» біля виплат. Для замовлення без накладної натисніть маленьку кнопку з іконкою буфера праворуч від «Немає ТТН» у тому самому рядку: номер із буфера з’явиться в короткому вікні. Перевірте замовлення й 14 цифр, потім натисніть «Зберегти ТТН». Якщо доступу до буфера немає, скористайтеся Ctrl+V, ⌘V або меню поля. «Немає ТТН» відкриває ручне введення. Після збереження замовлення зникне з цього списку, а після підтвердження руху його маржа увійде в «Маржу в процесі».'],
    ['Вибірка з аналітики','Тут зібрані заявки за вибраним результатом та періодом. Дата відповідає надходженню заявки. Лічильник показує кількість знайдених записів.'],
    recipientPhoneTip,
    recipientTip,
    ['Перевірка заявки','Пошук працює за ім’ям, телефоном, товаром або ТТН. Введіть прізвище або його частину. CRM перевірить контакт покупця й поле «ПІБ отримувача» без урахування регістру. Для ТТН введіть повний номер або останні 4 цифри. Пошук враховує вибрані фільтри. Олівець відкриває картку з цінами, даними отримувача й ТТН.'],
    ['Після редагування','Якщо змінити статус, заявка може зникнути з цієї вибірки. Щоб переглянути оновлені підсумки, поверніться до «Аналітики».']
  ]
};
let hintTimer,hintPinned=false;
function hideScreenHint(){
  clearTimeout(hintTimer);
  hintPinned=false;
  screenHint.hidden=true;
}
function showScreenHint(){
  clearTimeout(hintTimer);
  if(screenHint.hidden)screenHint.scrollTop=0;
  screenHint.hidden=false;
  const rect=screenInfo.getBoundingClientRect();
  const below=innerHeight-rect.bottom-16,above=rect.top-16;
  const openAbove=below<280&&above>below;
  screenHint.style.maxHeight=Math.max(80,openAbove?above:below)+'px';
  const box=screenHint.getBoundingClientRect();
  screenHint.style.left=Math.max(8,Math.min(rect.left,document.documentElement.clientWidth-box.width-8))+'px';
  screenHint.style.top=(openAbove?rect.top-box.height-6:rect.bottom+6)+'px';
}
function delayHintClose(){
  clearTimeout(hintTimer);
  if(!hintPinned)hintTimer=setTimeout(hideScreenHint,250);
}
screenInfo.onpointerenter=e=>{if(e.pointerType==='mouse')showScreenHint();};
screenInfo.onpointerleave=e=>{if(e.pointerType==='mouse')delayHintClose();};
screenHint.onpointerenter=()=>clearTimeout(hintTimer);
screenHint.onpointerleave=e=>{if(e.pointerType==='mouse')delayHintClose();};
screenInfo.onfocus=()=>{if(screenInfo.matches(':focus-visible'))showScreenHint();};
screenInfo.onclick=()=>{
  if(hintPinned)return hideScreenHint();
  hintPinned=true;
  showScreenHint();
};
screenInfo.onkeydown=e=>{
  if(screenHint.hidden)return;
  const step={ArrowDown:48,ArrowUp:-48,PageDown:screenHint.clientHeight-50,PageUp:50-screenHint.clientHeight}[e.key];
  if(step){e.preventDefault();screenHint.scrollBy(0,step);}
};
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideScreenHint();});
function closeOutsideHint(e){
  if(!screenInfo.contains(e.target)&&!screenHint.contains(e.target))hideScreenHint();
}
document.addEventListener('pointerdown',closeOutsideHint);
document.addEventListener('focusin',closeOutsideHint);
window.addEventListener('resize',hideScreenHint);
window.addEventListener('scroll',hideScreenHint);
function recipientControl(lead){
  if(state.queue!=='new'||fromReport||!recipientFields.some(key=>lead[key]?.trim()))return '';
  return '<button type="button" class="recipient-info" aria-haspopup="dialog" aria-controls="recipient-popup" data-recipient="'+escape(lead.id)+'" aria-label="Дані отримувача — '+escape(lead.name)+'">'+infoIcon+'</button>';
}
function commentControl(lead){
  if(!lead.notes?.trim()||outcomeFor(lead)==='received')return '';
  return '<button type="button" class="comment-info" data-comment="'+escape(lead.id)+'" aria-label="Коментар — '+escape(lead.name)+'">'+
    '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+
    '<path d="M6 3h12a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3h-9l-6 4V6a3 3 0 0 1 3-3Z M7.5 8.5h9 M7.5 12.5h6"/></svg></button>';
}
const recipientPopup=document.createElement('dialog');
recipientPopup.id='recipient-popup';
recipientPopup.setAttribute('aria-label','Дані отримувача');
recipientPopup.setAttribute('closedby','none');
recipientPopup.oncancel=e=>e.preventDefault();
recipientPopup.onclose=()=>{if(!recipientPopup.open)recipientPopup.replaceChildren();};
window.addEventListener('resize',()=>{
  if(!recipientPopup.open)return;
  const box=recipientPopup.getBoundingClientRect();
  recipientPopup.style.left=Math.max(10,Math.min(box.left,document.documentElement.clientWidth-box.width-10))+'px';
  recipientPopup.style.top=Math.max(10,Math.min(box.top,innerHeight-box.height-10))+'px';
});
document.body.append(recipientPopup);
function recipientSummary(lead){
  const branch=lead.recipient_branch?.trim()||'';
  const number=branch.match(/(?:№\s*|^)(\d+)/u)?.[1];
  return [
    lead.recipient_name,
    lead.recipient_phone?.replace(/\s/g,''),
    lead.recipient_city,
    number?'Відділення №'+number:branch,
    lead.details,
    'Спосіб оплати Наложений Платіж',
    lead.sale_total!=null?lead.sale_total+' грн':null
  ].map(line=>String(line??'').trim().replace(/\s+/g,' ')||'—').join('\n');
}
function showRecipient(button){
  const lead=state.leads.find(l=>l.id===button.dataset.recipient);
  if(!lead)return;
  hideComment();
  const close=document.createElement('button');
  close.type='button';
  close.className='recipient-close';
  close.setAttribute('aria-label','Закрити дані отримувача');
  close.textContent='×';
  close.onclick=()=>recipientPopup.close();
  const copyAll=document.createElement('button'),fallback=document.createElement('p');
  copyAll.type='button';
  copyAll.className='recipient-copy-all';
  copyAll.title='Копіювати всі дані замовлення';
  copyAll.setAttribute('aria-label',copyAll.title);
  copyAll.innerHTML=copyIcon;
  fallback.hidden=true;
  fallback.style.whiteSpace='pre-wrap';
  copyAll.onclick=()=>{
    fallback.hidden=true;
    fallback.textContent=recipientSummary(lead);
    copyValue(copyAll,fallback,fallback.textContent);
  };
  recipientPopup.replaceChildren(close,copyAll,fallback);
  const labels={recipient_name:'ПІБ',recipient_phone:'Телефон отримувача',recipient_city:'Місто отримувача',recipient_branch:'Відділення Нової пошти'};
  Object.entries(labels).forEach(([key,title])=>{
    const text=lead[key]?.trim();
    if(!text)return;
    const label=document.createElement('small'),row=document.createElement('div');
    const value=document.createElement('span'),copy=document.createElement('button');
    label.textContent=title;
    value.textContent=key==='recipient_phone'?formatPhone(text):text;
    copy.type='button';
    const copied=key==='recipient_city'?settlementName(text):key==='recipient_phone'?text.replace(/\s/g,''):text;
    copy.title=key==='recipient_city'?'Копіювати назву — '+copied:'Копіювати — '+title;
    copy.setAttribute('aria-label',copy.title);
    copy.innerHTML=copyIcon;
    copy.onclick=()=>copyValue(copy,value,copied);
    row.append(value,copy);
    recipientPopup.append(label,row);
  });
  recipientPopup.showModal();
  positionRowPopup(button,recipientPopup);
}
function showComment(button){
  const lead=state.leads.find(l=>l.id===button.dataset.comment);
  if(!lead)return;
  hideComment();
  commentButton=button;
  const label=document.createElement('small'),value=document.createElement('div');
  label.textContent='Коментар · '+lead.name;
  value.textContent=lead.notes;
  commentPopup.replaceChildren(label,value);
  commentPopup.hidden=false;
  commentPopup.scrollTop=0;
  button.setAttribute('aria-describedby',commentPopup.id);
  positionRowPopup(button,commentPopup);
}
function positionRowPopup(button,popup){
  const rect=button.getBoundingClientRect();
  const space=Math.max(rect.top,innerHeight-rect.bottom)-18;
  if(popup===commentPopup)popup.style.maxHeight=space+'px';
  const box=popup.getBoundingClientRect();
  const left=Math.max(10,Math.min(rect.left+rect.width/2-box.width/2,document.documentElement.clientWidth-box.width-10));
  const top=rect.bottom+box.height+18<=innerHeight?rect.bottom+8:Math.max(10,rect.top-box.height-8);
  popup.style.left=left+'px';
  popup.style.top=top+'px';
}
function delayCommentClose(){commentTimer=setTimeout(hideComment,200);}
commentPopup.onpointerenter=()=>clearTimeout(commentTimer);
commentPopup.onpointerleave=delayCommentClose;
document.addEventListener('pointerdown',e=>{
  if(commentButton&&!commentButton.contains(e.target)&&!commentPopup.contains(e.target))hideComment();
},true);
document.addEventListener('keydown',e=>{if(e.key==='Escape')hideComment();});
window.addEventListener('resize',hideComment);
window.addEventListener('scroll',e=>{if(commentButton&&e.target!==commentPopup)hideComment();},true);
let rowsDay='';
function renderRows(leads){
  hideComment();
  resetPayoutClicks();
  state.leads=leads;
  rowsDay=today();
  const completed=['completed','received','transit','pending','post_refused'].includes(state.queue)||Object.hasOwn(outcomeLabels,state.queue);
  const showLanding=!completed&&state.queue!=='new';
  $('#product-column').textContent=showLanding?'Товар / лендінг':'Товар';
  $('#delivery-column').hidden=!completed;
  $('#delivery-column').previousElementSibling.textContent=['completed','received','paid','unmarked'].includes(state.queue)?'Оплачено':'Дії';
  $('#lead-list').classList.toggle('with-delivery',completed);
  $('#lead-list').classList.toggle('inbox',state.queue==='new'&&!fromReport);
  const term=$('#search').value.trim().toLocaleLowerCase('uk');
  $('#rows').innerHTML=leads.map(l=>{
    const match=term&&l.recipient_name?.toLocaleLowerCase('uk').includes(term)&&l.recipient_name!==l.name;
    const history=historyBadges(l.history);
    const extra=match?'<div class="recipient-match"><small>Отримувач · '+escape(l.recipient_name)+'</small>'+history+'</div>':history;
    const date=new Date(l.created_at).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv',day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
    const multiple=l.quantity>1;
    const quantity=multiple?'<span class="lead-quantity">'+escape(l.quantity)+' шт.</span>':'';
    const details=showLanding?'<small>'+escape(l.landing)+(multiple?'':' · 1 шт.')+'</small>':'';
    return '<tr><td><strong>'+escape(l.name)+'</strong><small class="contact-phone"><a data-number="'+escape(formatPhone(l.phone))+'" href="tel:'+escape(l.phone)+'">'+escape(formatPhone(l.phone))+'</a>'+
      '<button type="button" class="copy-phone" title="Копіювати номер телефону" aria-label="Копіювати номер телефону">'+copyIcon+'</button></small>'+extra+'</td>'+
      '<td><strong>'+escape(productById(l.product_id)?.name||l.product)+'</strong>'+quantity+details+(completed?'':deliveryLine(l))+'</td>'+
      amountCell(l)+'<td>'+escape(date)+'</td>'+
      '<td><div class="row-actions">'+(completed?payoutControl(l):recipientControl(l))+commentControl(l)+'<button type="button" class="secondary edit-lead" data-id="'+escape(l.id)+'" title="Редагувати" '+
      'aria-label="Редагувати заявку — '+escape(l.name)+'" aria-haspopup="dialog"'+(moving.has(l.id)?' disabled':'')+'>'+editIcon+'</button>'+quickAction(l)+'</div></td>'+
      (completed?deliveryCell(l):'')+'</tr>';
  }).join('');
  for(const button of document.querySelectorAll('#rows .recipient-info'))button.onclick=()=>showRecipient(button);
  for(const button of document.querySelectorAll('#rows .comment-info')){
    button.onpointerenter=e=>{if(e.pointerType==='mouse')showComment(button);};
    button.onpointerleave=e=>{if(e.pointerType==='mouse')delayCommentClose();};
    button.onfocus=()=>{if(button.matches(':focus-visible'))showComment(button);};
    button.onblur=()=>{if(commentButton===button)hideComment();};
    button.onclick=()=>commentButton===button?hideComment():showComment(button);
  }
  $('#empty').hidden=leads.length>0;
}
const outcomeKeys=['received','transit','cancelled','post_refused'];
const numbers=new Intl.NumberFormat('uk-UA',{maximumFractionDigits:1});
function renderOutcomes(totals){
  const counts=outcomeKeys.map(key=>totals[key]);
  const answered=counts.reduce((sum,value)=>sum+value,0);
  $('#answered').textContent=numbers.format(answered);
  $('#qty-new').textContent=totals.new;
  $('#qty-pending').textContent=totals.pending;
  // Keep the bars proportional and round only the text, so equal counts have equal percentages.
  const rateLabel=n=>answered?numbers.format(n*100/answered)+'%':'—';
  outcomeKeys.forEach((key,i)=>{
    const n=counts[i],ones=n%10;
    const noun=n%100>=11&&n%100<=14?'заявок':ones===1?'заявка':ones>=2&&ones<=4?'заявки':'заявок';
    $('#rate-'+key).textContent=rateLabel(n);
    $('#qty-'+key).textContent=numbers.format(n)+' '+noun;
    $('#rate-'+key).parentElement.style.setProperty('--share',(answered?n*100/answered:0)+'%');
  });
  const refused=totals.cancelled+totals.post_refused;
  $('#refusal-total').textContent=answered?'Відмов і повернень — '+numbers.format(refused)+' із '+numbers.format(answered)+' ('+rateLabel(refused)+')':'Ще немає опрацьованих заявок';
}
function renderStats(all){
  // Menu badges and catalog show lifetime totals. Reuse the daily aggregates for the selected dates.
  statsRows=all;
  if(state.view==='ads')ads.render();
  if(dateDialog.open)markDraft();
  if(siteMarkup&&!siteBusy)drawSites();
  const counts={new:0,completed:0};
  for(const row of all)if(Object.hasOwn(counts,row.status))counts[row.status]+=Number(row.total);
  $('#m-new').textContent=counts.new;
  $('#mobile-count').hidden=!counts.new;
  $('#mobile-count').textContent=counts.new>99?'99+':counts.new;
  $('#m-completed').textContent=counts.completed;
  const report=summarize(all,ads.rows());
  state.grouped=report.products;
  renderCatalog();
  renderAnalytics(all,report);
}
function renderAnalytics(all,fullReport){
  if(state.view==='analytics')showPeriod();
  const range=selectedDates();
  const periodRows=range?all.filter(r=>r.day>=range.from&&r.day<=range.to):all;
  const payouts=payoutSummary(periodRows);
  const debt=returnBalance(periodRows,payouts).outstanding;
  $('#refusal-loss').textContent=cash(debt);
  $('#refusal-loss').className=debt?'negative':'';
  for(const [key,group] of Object.entries({...payouts,warehouse:warehouseSummary(periodRows)})){
    $('#summary-'+key).textContent=numbers.format(group.count);
    const amount=$('#summary-'+key+'-amount');
    amount.textContent=cash(group.amount);
    if(group.amount===null)amount.title='Для частини посилок бракує ціни продажу або закупівлі.';
    else amount.removeAttribute('title');
  }
  const rows=periodRows.filter(r=>{
    if(isPayoutFilter(analyticsOutcome))return r.outcome==='received'&&Boolean(r.paid)===(analyticsOutcome==='paid');
    return !analyticsOutcome||deliveryFilter(r)===analyticsOutcome;
  });
  const {totals,money,products}=range||analyticsOutcome||!fullReport?summarize(rows,ads.rows(range)):fullReport;
  financialStats(money,products,rows.reduce((n,row)=>n+(row.detail==='review'?row.total:0),0));
  $('#m-total').textContent=Object.values(totals).reduce((a,b)=>a+b,0);
  $('#m-processing').textContent=totals.processing;
  renderOutcomes(totals);
  renderSummary(totals,money.ads);
  const bySource=new Map();
  const first=range?.from||rows.map(r=>r.day).sort()[0]||today(),last=range?.to||today();
  const periodText=range?(first===last?stamp(first):stamp(first)+' – '+stamp(last)):'за весь час';
  $('#sources-period').textContent=range?periodText:'Заявки за весь час';
  const span=Math.max(1,Math.round((Date.parse(last)-Date.parse(first))/86400000)+1);
  const step=Math.max(1,Math.ceil(span/31)),buckets=[];
  for(let i=0;i<span;i+=step){
    const day=new Date(Date.parse(first)+i*86400000).toISOString().slice(0,10);
    const end=new Date(Date.parse(first)+Math.min(i+step-1,span-1)*86400000).toISOString().slice(0,10);
    buckets.push({label:day===end?stamp(day):stamp(day)+' – '+stamp(end),total:0,confirmed:0});
  }
  let total=0,confirmed=0;
  for(const row of rows){
    const count=Number(row.total);
    bySource.set(row.landing,(bySource.get(row.landing)||0)+count);
    const index=Math.floor((Date.parse(row.day)-Date.parse(first))/86400000/step);
    const bucket=buckets[Math.min(buckets.length-1,index)];
    bucket.total+=count;
    total+=count;
    if(row.status==='completed'){
      bucket.confirmed+=count;
      confirmed+=count;
    }
  }
  $('#chart-total').textContent=numbers.format(total);
  $('#chart-confirmed').textContent=numbers.format(confirmed);
  const max=Math.max(1,...buckets.map(b=>b.total));
  const chart=$('#chart');
  chart.innerHTML='<div class="chart-plot" role="group" aria-label="Динаміка заявок '+escape(periodText)+'">'+
    (total?'<div class="chart-bars">'+buckets.map(b=>{
      const label=escape(b.label)+' · Заявки '+b.total+' · Підтверджені '+b.confirmed;
      const small=b.confirmed>0&&95*b.confirmed/max<18;
      return '<div class="chart-column" role="img" aria-label="'+label+'" title="'+label+'">'+
        (b.total?'<strong>'+b.total+'</strong>':'')+
        '<div class="chart-bar"><div class="chart-confirmed">'+
        (b.confirmed&&!small?b.confirmed:'')+'</div></div>'+
        (small?'<small>'+b.confirmed+'</small>':'')+'</div>';
    }).join('')+'</div>':'<p class="empty">За цей період заявок немає.</p>')+
    '<div class="chart-dates"><span>'+stamp(first)+'</span>'+
    (first===last?'':'<span>'+stamp(last)+'</span>')+'</div></div>';
  chart.querySelectorAll('.chart-bar').forEach((bar,i)=>{
    const {total,confirmed}=buckets[i];
    bar.style.height=95*total/max+'px';
    bar.firstElementChild.style.height=(total?100*confirmed/total:0)+'%';
  });
  $('#sources-summary').innerHTML=[...bySource].sort((a,b)=>b[1]-a[1]).map(([name,total])=>'<div class="source-line"><span>'+escape(name)+'</span><strong>'+total+'</strong></div>').join('')||'<p class="empty">Поки немає заявок.</p>';
}
// Only keep the first page of each sidebar queue, scoped to this login and exact filters.
let lists=new Map();
function resetLists(){lists=new Map();}
async function warmQueue(status){
  const cache=lists;
  const p=new URLSearchParams({scope:'all',status,...(status==='completed'?{hidePaid:'1'}:{}),q:'',page:'1'});
  try{
    const list=await api('/api/leads?'+p);
    if(cache===lists&&!cache.has(status))cache.set(status,{key:p.toString(),list});
  }catch{ /* A normal tab load retries and reports any error. */ }
}
function displayList(list,p,redraw){
  state.total=list.total;
  if(redraw||rowsDay!==today())renderRows(list.leads);
  const pages=Math.max(1,Math.ceil(list.total/leadPageSize));
  const count=$('#list-count');
  const countText=numbers.format(state.total);
  count.title=(p.get('q')?'Збігів за пошуком — ':p.has('from')?'Заявок за період — ':'Заявок у розділі — ')+countText;
  if(count.textContent!==countText)count.textContent=countText;
  $('.pagination').hidden=state.total<leadPageSize;
  $('#page-label').textContent='Сторінка '+state.page+' із '+pages;
  $('#prev').disabled=state.page<=1;$('#next').disabled=state.page>=pages;
}
const callIcon='<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M4 3h4l2 5-3 3a16 16 0 0 0 6 6l3-3 5 2v4c0 1-1 2-2 2C10 21 3 14 2 5q0-2 2-2Z"/></svg>';
let callsMarkup='',calls=[],callSequence=0,callBusy=false;
const callsPanel=$('#calls-panel'),callsButton=$('#calls-toggle');
let callTimer;
const seenCalls=new Set();
const callKey=l=>[l.id,l.ttn,l.branch_since,l.snooze_until].join('/');
function toggleCalls(open){
  if(!open){callsPanel.close();return;}
  if(!calls.length)return;
  if(!callsPanel.open)callsPanel.showModal();
  calls.forEach(l=>seenCalls.add(callKey(l)));
}
callsButton.onclick=()=>toggleCalls(true);
$('#calls-close').onclick=()=>toggleCalls(false);
function waitLabel(n){
  return n+' '+({one:'день',few:'дні',many:'днів'}[summaryPlural.select(n)]);
}
function drawCalls(){
  const count=calls.length;
  $('#calls-bar').hidden=!count&&!$('#calls-error').textContent;
  callsButton.hidden=!count;
  callsButton.innerHTML=callIcon+' Передзвонити <b>'+count+'</b>';
  $('#calls-title').textContent='Передзвонити · '+count;
  if(!count)toggleCalls(false);
  const markup=calls.map(l=>'<div class="call-item" data-call="'+escape(l.id)+'"><div><strong>'+escape(l.name)+'</strong>'+
    '<a href="tel:'+escape(l.phone)+'">'+escape(formatPhone(l.phone))+'</a></div>'+
    '<div>'+escape(l.product)+'<small>ТТН '+escape(l.ttn)+'</small></div>'+
    '<div><b class="wait-days urgent">'+waitLabel(l.days)+'</b><small>З '+stamp(l.branch_since)+(l.tracking_error?' · статус не оновлено':'')+'</small></div>'+
    '<div class="call-actions"><button type="button" data-choice="done">Зроблено</button>'+
    '<button type="button" class="secondary" data-choice="later">Нагадати через 2 години</button></div></div>').join('');
  if(!callBusy&&callsMarkup!==markup)$('#calls-list').innerHTML=callsMarkup=markup;
}
async function refreshCalls(){
  if(!state.loaded||callBusy)return;
  const seq=++callSequence;
  try{
    const data=await api('/api/callbacks');
    if(seq!==callSequence)return;
    clearTimeout(callTimer);
    const now=Date.now();
    calls=data.calls.filter(l=>!(Date.parse(l.snooze_until)>now));
    const next=Math.min(...data.calls.map(l=>Date.parse(l.snooze_until)).filter(t=>t>now));
    if(Number.isFinite(next))callTimer=setTimeout(refreshCalls,next-now+100);
    $('#calls-error').textContent=$('#calls-message').textContent='';
    drawCalls();
    if(calls.some(l=>!seenCalls.has(callKey(l)))&&!document.hidden){
      if(callsPanel.open||!document.querySelector('dialog[open]'))toggleCalls(true);
      else document.querySelector('dialog[open]').addEventListener('close',refreshCalls,{once:true});
    }
  }catch(e){
    if(seq!==callSequence)return;
    $('#calls-error').textContent=$('#calls-message').textContent='Нагадування недоступні. '+e.message;
    drawCalls();
  }
}
$('#calls-list').onclick=async e=>{
  const button=e.target.closest('[data-choice]');
  if(!button||callBusy)return;
  const lead=calls.find(l=>l.id===button.closest('[data-call]').dataset.call);
  if(!lead)return;
  const seq=++callSequence;
  callBusy=true;button.disabled=true;
  try{
    await api('/api/callbacks',{method:'PUT',body:JSON.stringify({id:lead.id,ttn:lead.ttn,branch_since:lead.branch_since,previous:lead.snooze_until??null,action:button.dataset.choice})});
    if(seq===callSequence)calls=calls.filter(l=>l.id!==lead.id);
  }catch(err){
    if(seq===callSequence)$('#calls-message').textContent=err.message;
    return;
  }finally{callBusy=false;button.disabled=false;}
  drawCalls();void refreshCalls();
};
const retryButton=$('#retry-errors'),retryProgress=$('#retry-progress');
let retrySequence=0,retryTimer,retryRunning=false;
async function refreshErrors(start=false){
  if(!active()||state.view!=='orders'||state.queue!=='completed')return;
  const seq=++retrySequence;
  clearTimeout(retryTimer);
  if(start){
    retryRunning=true;retryButton.disabled=true;
    retryProgress.textContent='Збираємо ТТН з помилками…';
  }
  try{
    const result=await (start?post('/api/tracking-errors',{}):api('/api/tracking-errors'));
    if(seq!==retrySequence||!state.loaded)return;
    const finished=retryRunning&&!result.running;
    retryRunning=result.running;
    $('#retry-bar').hidden=state.queue!=='completed'||(!result.total&&!finished);
    retryButton.hidden=!result.total;
    retryButton.disabled=retryRunning;
    retryButton.textContent=retryRunning?'Оновлюємо…':'Оновити';
    $('#retry-bar').classList.toggle('idle',!retryRunning&&!finished);
    retryButton.title='Оновити ТТН з помилками ('+result.total+')';
    retryProgress.textContent=retryRunning?'Перевірено '+result.done+' з '+result.total:
      finished?(result.total?'Залишилося з помилками — '+result.total:'Усі ТТН оновлено.'):'За всі дати й сторінки';
    if(retryRunning)retryTimer=setTimeout(()=>{retryTimer=null;refreshErrors();},1000);
    if(finished){
      resetLists();showMoveMessage(retryProgress.textContent);$('#retry-bar').hidden=!result.total;
      await load();
    }
  }catch(e){
    if(seq!==retrySequence)return;
    retryButton.disabled=false;retryRunning=false;
    retryProgress.textContent=e.message;
  }
}
retryButton.onclick=()=>refreshErrors(true);
async function load(){
  if(!state.loaded)return;
  void refreshCalls();
  if(state.view==='checklist')checklistController?.refresh();
  syncing=true;
  clearTimeout(pending);pending=null;
  const seq=++state.sequence,p=query(),error=$('#page-error');
  if(state.view==='settings')refreshSites();
  if(state.view==='orders'&&state.queue==='completed'&&!retryTimer)void refreshErrors();
  const opened=dialog.open?state.editing:null;
  if(state.view==='orders')selectView('orders');
  const key=p?.toString(),cache=lists;
  const status=p?.get('status');
  const remember=state.page===1&&!p?.get('q')&&(status==='new'||status==='completed');
  const saved=remember&&cache.get(status);
  if(p&&lastQuery!==key&&saved?.key===key){
    displayList(saved.list,p,true);
    lastQuery=key;
  }else if(p&&lastQuery!==key){
    renderRows([]);
    $('#empty').hidden=true;
    $('#list-count').textContent='…';
    $('.pagination').hidden=true;
    $('#prev').disabled=$('#next').disabled=true;
    lastQuery=key;
  }
  try{
    // A failed report or catalog refresh must not hide a successful orders query.
    const warnings=[];
    const optional=(path,label)=>api(path).catch(e=>{
      if(state.view!=='orders'||e.status===401)throw e;
      warnings.push(label+' — '+e.message);
      return null;
    });
    const [list,stats,inventory]=await Promise.all([p?api('/api/leads?'+p):null,
      optional('/api/stats?scope=all','Аналітика'),optional('/api/products','Каталог')]);
    if(seq!==state.sequence)return;
    let fresh=opened&&list?.leads.find(l=>l.id===opened.id);
    // The edited row may move to another page or leave the current filter.
    if(!fresh&&opened&&dialog.open&&opened===state.editing&&!isPreview){
      try{fresh=(await api('/api/leads/'+opened.id)).lead;}
      catch(e){
        if(e.status!==404)throw e;
        if(seq===state.sequence&&opened===state.editing&&dialog.open){
          dialog.close();resetLists();showMoveMessage('Заявку вже видалено.');
        }
      }
      if(seq!==state.sequence)return;
    }
    error.hidden=!warnings.length;
    error.textContent=warnings.join(' ');
    if(list&&state.page>Math.max(1,Math.ceil(list.total/leadPageSize))){
      state.page=Math.max(1,Math.ceil(list.total/leadPageSize));return load();
    }
    const catalogChanged=!!inventory&&JSON.stringify(state.products)!==JSON.stringify(inventory.products);
    const rowsChanged=catalogChanged||(inventory&&inventory.tracking!==state.tracking)||(list&&JSON.stringify(state.leads)!==JSON.stringify(list.leads));
    if(inventory){state.products=inventory.products;state.tracking=inventory.tracking;}
    if(list){
      if(remember&&cache===lists)cache.set(status,{key,list});
      displayList(list,p,rowsChanged||!list.leads.length);
    }else lastQuery=null;
    if(stats){
      ads.update(stats);
      renderStats(stats.rows);
    }else if(catalogChanged)renderCatalog();
    syncDialogs(fresh,catalogChanged);
    if(warnings.length)syncStatus('Заявки оновлено · частина даних недоступна',true);
    else syncStatus((isPreview?'Демо · ':'Автооновлення · ')+new Date().toLocaleTimeString('uk-UA',{hour:'2-digit',minute:'2-digit',second:'2-digit'}));
  }catch(e){
    if(seq===state.sequence){
      error.textContent=e.message;error.hidden=false;
      syncStatus('Немає зв’язку · повторимо автоматично',true);
    }
  }finally{
    if(seq===state.sequence)syncing=false;
  }
}
$('#login-form').addEventListener('submit',async e=>{
  e.preventDefault();const form=e.currentTarget;$('#login-error').textContent='';
  try{await post('/api/login',Object.fromEntries(new FormData(form)));form.reset();showWorkspace(await api('/api/session'));}
  catch(err){$('#login-error').textContent=err.message;}
});
$('#logout').addEventListener('click',async()=>{try{await post('/api/logout',{});showLogin();}catch(e){$('#page-error').textContent=e.message;$('#page-error').hidden=false;}});
const compactSearch=window.matchMedia('(max-width:450px)');
function sizeSearchLabel(){ $('#search').placeholder=compactSearch.matches?'ПІБ, ТТН':'ПІБ, телефон, товар або ТТН'; }
compactSearch.addEventListener('change',sizeSearchLabel);
sizeSearchLabel();
showReceived.onchange=()=>{
  if(isPayoutFilter(orderOutcome)||['on_way','at_branch'].includes(orderOutcome))orderOutcome='';
  showPeriod();
  selectQueue(state.queue);
};
showArrived.onchange=()=>{
  orderOutcome=showArrived.checked?'at_branch':'';
  if(showArrived.checked)showReceived.checked=false;
  showPeriod();
  selectQueue(state.queue);
};
let timer;$('#search').addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>{state.page=1;load();},250);});
$('#prev').addEventListener('click',()=>{if(state.page>1){state.page--;load();if(phoneLayout.matches)window.scrollTo(0,0);}});
$('#next').addEventListener('click',()=>{if(state.page*leadPageSize<state.total){state.page++;load();if(phoneLayout.matches)window.scrollTo(0,0);}});
const dialog=$('#lead-dialog'),form=$('#lead-form'),f=form.elements;
const cash=n=>n==null?'—':Number(n).toLocaleString('uk-UA')+' грн';
const tone=n=>n==null?'':n<0?'negative':'positive';
const decimal=input=>input.value===''?null:Number(input.value);
const diff=(total,cost,n)=>total==null||cost==null||!n?null:total-cost*n;
const productById=id=>state.products.find(p=>p.id===id);
const productDialog=$('#product-dialog'),productForm=$('#product-form'),pf=productForm.elements;
const side=$('.sidebar');
const phoneLayout=matchMedia('(max-width:760px)');
const mobileMenu=$('#mobile-menu'),mobileTabs=$('#mobile-tabs');
for(const tab of mobileTabs.querySelectorAll('[data-tab]')){
  const target=$('#'+tab.dataset.tab+'-tab');
  tab.prepend(target.querySelector('svg').cloneNode(true));
  tab.onclick=()=>target.click();
}
function closeMobileMenu(){
  if(!mobileMenu.open)return;
  mobileMenu.close();
  mobileTabs.before(side);
}
$('#mobile-more').onclick=()=>{
  mobileMenu.append(side);
  mobileMenu.showModal();
};
mobileMenu.querySelector('button').onclick=closeMobileMenu;
mobileMenu.oncancel=e=>{e.preventDefault();closeMobileMenu();};
mobileMenu.onclick=e=>{
  if(e.target===mobileMenu&&e.clientY<mobileMenu.getBoundingClientRect().top)closeMobileMenu();
};
phoneLayout.onchange=()=>{
  closeMobileMenu();
  delete screenHint.dataset.screen;
  if(state.loaded)selectView(state.view);
};
let checklistController=null;
function menu(open){
  if(!open)closeMobileMenu();
  side.classList.toggle('expanded',open);
  $('#menu-toggle').setAttribute('aria-expanded',String(open));
}
$('#menu-toggle').onclick=()=>menu(!side.classList.contains('expanded'));
function selectView(view){
  if(view!==state.view)hideComment();
  state.view=view;
  if(view!=='orders'||state.queue!=='completed')$('#retry-bar').hidden=true;
  if(view==='checklist')checklistController?.refresh();
  const orders=view==='orders';
  for(const key of ['orders','catalog','ads','analytics','checklist','settings'])$('#'+key).hidden=key!==view;
  $('#order-tools').hidden=!orders;
  $('#refresh-tools').hidden=view!=='settings';
  if(view==='settings'){syncTrackingInterval();refreshHealth();}
  $('#list-count').hidden=!orders;
  showPeriod();
  $('.catalog-tools').hidden=view!=='catalog';
  if(view==='ads')ads.render();
  const titles={ads:'Реклама',catalog:'Товари',analytics:'Аналітика',checklist:'Чеклист лендінгу',settings:'Налаштування'};
  const title=orders?(listTitles[state.queue]||outcomeLabels[state.queue]):titles[view];
  $('#heading').textContent=title;
  const tipKey=orders?(fromReport?'report':state.queue):view;
  if(screenHint.dataset.screen!==tipKey||screenHint.dataset.title!==title){
    hideScreenHint();
    screenHint.dataset.screen=tipKey;
    screenHint.dataset.title=title;
    screenInfo.setAttribute('aria-label','Як працює розділ «'+title+'»');
    const tips=screenTips[tipKey]||screenTips.report;
    screenHint.innerHTML='<strong>'+escape(title)+'</strong>'+(phoneLayout.matches?[screenTips.mobile,...tips]:tips)
      .map(([label,description])=>'<p><b>'+escape(label)+'</b>'+escape(description)+'</p>').join('');
    screenHint.scrollTop=0;
  }
  const selected=orders?(fromReport?'analytics':state.queue):view;
  const activeTab=mobileTabs.querySelector('[data-tab="'+selected+'"]')||$('#mobile-more');
  for(const tab of mobileTabs.querySelectorAll('button')){
    if(tab===activeTab)tab.setAttribute('aria-current','page');
    else tab.removeAttribute('aria-current');
  }
  for(const button of document.querySelectorAll('[data-view]')){
    const active=button.dataset.view===(orders?(fromReport?'analytics':state.queue):view);
    button.setAttribute('aria-pressed',String(active));
    if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');
  }
}
for(const link of document.querySelectorAll('[data-report]'))link.onclick=()=>{
  $('#search').value='';$('#move-message').textContent='';
  fromReport=true;
  const report=link.dataset.report;
  const group=isPayoutFilter(analyticsOutcome)?'received':deliveryGroups[analyticsOutcome];
  const detail=group===report?analyticsOutcome:report;
  selectView('orders');selectQueue(detail);window.scrollTo(0,0);
};
for(const button of document.querySelectorAll('[data-view]'))button.onclick=()=>{
  menu(false);
  const key=button.dataset.view;
  fromReport=false;
  $('#move-message').textContent='';
  if(button.dataset.queue){
    $('#search').value='';
    selectView('orders');selectQueue(key);
  }else{
    selectView(key);load();
    if(key==='catalog')syncProducts(true);
  }
  window.scrollTo(0,0);
};
let interval,events,pending,syncing=false;
let isPreview=false;
const active=()=>state.loaded&&!document.hidden;
function syncStatus(message,waiting=false){
  const label=$('#sync');
  label.textContent=message;
  label.dataset.status=waiting?'waiting':'ok';
}
function requestSync(){
  if(!active()||pending)return;
  // Coalesce write bursts without cancelling an ongoing read or an operator's save.
  pending=setTimeout(()=>{
    pending=null;
    if(!active())return;
    if(syncing||moving.size||form.querySelector('.primary').disabled||(productDialog.open&&productForm.querySelector('.primary').disabled)){
      requestSync();
      return;
    }
    load();
  },180);
}
function startSync(){
  if(!active())return;
  clearInterval(interval);
  interval=setInterval(()=>{
    if(!events&&navigator.onLine)connectEvents();
    requestSync();
  },Number($('#interval').value)*1000);
  connectEvents();
}
function connectEvents(){
  if(!active()||isPreview||events||!window.EventSource)return;
  try{
    const stream=new EventSource('/api/events');
    events=stream;
    stream.onmessage=requestSync;
    stream.onopen=()=>{if(events===stream)requestSync();};
    stream.addEventListener('signed-out',()=>{if(events===stream)showLogin();});
    stream.onerror=()=>{
      if(events!==stream)return;
      if(stream.readyState===EventSource.CLOSED){
        stream.close();events=null;
      }
      // EventSource retries transient errors. Leave full reads to the fallback timer
      // and the first successful reconnect, even if a proxy repeatedly closes the stream.
      if(!navigator.onLine)syncStatus('Немає зв’язку · повторимо автоматично',true);
    };
  }catch{events=null;}
}
function stopSync(){
  clearInterval(interval);
  clearTimeout(pending);pending=null;
  events?.close();events=null;
}
function resumeSync(){
  if(!active())return;
  startSync();
  requestSync();
}
document.addEventListener('visibilitychange',()=>document.hidden?stopSync():resumeSync());
setInterval(refreshHealth,10000);
document.addEventListener('visibilitychange',refreshHealth);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refreshErrors();});
window.addEventListener('pagehide',stopSync);
window.addEventListener('pageshow',e=>{if(e.persisted)resumeSync();});
window.addEventListener('online',resumeSync);
window.addEventListener('offline',()=>{
  if(state.loaded&&!isPreview)syncStatus('Немає зв’язку · повторимо автоматично',true);
});
try{
  const value=localStorage.getItem('crm-refresh-seconds');
  if(['15','30','60'].includes(value))$('#interval').value=value;
}catch{}
const trackingInterval=$('#tracking-interval'),trackingStatus=$('#tracking-status');
let trackingBusy=false,trackingMinutes='';
async function syncTrackingInterval(save=false){
  if(trackingBusy)return;
  trackingBusy=true;
  trackingInterval.disabled=true;
  trackingStatus.className='';
  trackingStatus.textContent=save?'Зберігаємо…':'';
  try{
    const options=save?{method:'PUT',body:JSON.stringify({minutes:Number(trackingInterval.value)})}:{};
    const result=await api('/api/tracking-interval',options);
    trackingMinutes=String(result.minutes);
    if(save)trackingStatus.textContent=state.demo?'Демо · ТТН не перевіряються':'Збережено для всієї CRM';
  }catch(error){
    if(!save)trackingMinutes='';
    trackingStatus.className='error';
    trackingStatus.textContent=error.message;
  }finally{
    trackingInterval.value=trackingMinutes;
    trackingInterval.disabled=!trackingMinutes;
    trackingBusy=false;
  }
}
trackingInterval.onchange=()=>syncTrackingInterval(true);
$('#interval').onchange=()=>{
  startSync();
  try{localStorage.setItem('crm-refresh-seconds',$('#interval').value);$('#prefs-status').textContent='Збережено.';}
  catch{$('#prefs-status').textContent='Діє до закриття сторінки.';}
};
let leadDirty=false,productDirty=false;
form.addEventListener('input',()=>{leadDirty=true;});
productForm.addEventListener('input',()=>{productDirty=true;});
function syncDialogs(latest,catalogChanged){
  const oldProduct=state.productEditing;
  if(productDialog.open&&oldProduct){
    const fresh=productById(oldProduct.id);
    if(!fresh){
      $('#product-error').textContent='Цей товар уже видалено. Закрийте картку й перевірте каталог.';
      productForm.querySelector('.primary').disabled=true;
    }else if(fresh.version>oldProduct.version){
      if(productDirty)$('#product-changed').hidden=false;
      else{
        state.productEditing=fresh;
        pf.name.value=fresh.name;pf.sale_price.value=fresh.sale_price??'';pf.cost_price.value=fresh.cost_price??'';
        pf.return_fee.value=fresh.return_fee??'';
        fillVariants(fresh);
        calculateProduct();
      }
    }
  }
  if(!dialog.open)return;
  if(catalogChanged){
    const selected=f.product_id.value;
    if(selected&&!productById(selected)&&!state.editing){
      f.product.value=f.product_id.selectedOptions[0].textContent;
      $('#form-error').textContent='Товар видалено з каталогу. Перевірте назву й ціни перед збереженням.';
    }
    fillProducts(selected);
    showVariantMatch();
  }
  const current=state.editing;
  if(!current||!latest||latest.id!==current.id)return;
  if(latest.history)$('#buyer-history').innerHTML=historyBadges(latest.history);
  if(latest.version>current.version){
    if(!leadDirty&&!productDialog.open&&!form.querySelector('.primary').disabled){
      fillLead(latest);
      return;
    }
    $('#lead-changed').hidden=false;
  }
  // Delivery changes have their own timeline. Keep edits and the original version for optimistic locking.
  if(latest.ttn===current.ttn&&!$('#refresh-ttn').disabled){
    for(const key of ['delivery_status','delivery_code','tracking_error','checked_at'])current[key]=latest[key];
    shipping();
  }
}
const amountCell=l=>{
  const outcome=outcomeFor(l);
  if(outcome==='post_refused'){
    const fee=l.return_fee??refusalFee;
    const label=fee?(l.return_settled_at?'Погашено':'До погашення'):outcomeLabels[deliveryDetail(l)];
    return '<td class="amount">'+cash(l.sale_total)+'<small class="'+(l.return_settled_at?'positive':'negative')+'">'+label+' · '+(fee?'−':'')+cash(fee)+'</small></td>';
  }
  if(deliveryDetail(l)==='review')return '<td class="amount">'+cash(l.sale_total)+'<small>Потрібна перевірка</small></td>';
  if(outcome==='transit'||outcome==='pending')return '<td class="amount">'+cash(l.sale_total)+'<small>'+(outcome==='transit'?'У процесі':'Без підтвердження')+'</small></td>';
  if(l.status==='cancelled')return '<td class="amount">'+cash(l.sale_total)+'<small class="negative">Без продажу</small></td>';
  const gap=diff(l.sale_total,l.unit_cost,l.quantity);
  return '<td class="amount">'+cash(l.sale_total)+'<small class="'+tone(gap)+'">'+
    (gap==null?(l.unit_cost==null?'Без закупівлі':'Без суми'):(gap>0?'+':'')+cash(gap))+'</small></td>';
};
const validTTN=number=>/^\d{14}$/.test(number);
const ttnDigits=value=>value.replace(/\D/g,'');
const formatTTN=value=>ttnDigits(value).replace(/^(\d{2})(\d{0,4})(\d{0,4})(\d*)$/,'$1 $2 $3 $4').trim();
for(const input of document.querySelectorAll('input[name="ttn"]')){
  input.addEventListener('beforeinput',event=>{
    const {selectionStart:start,selectionEnd:end,value}=input;
    if(start!==end)return;
    if(event.inputType==='insertText'&&ttnDigits(value).length>=14)event.preventDefault();
    // Delete the adjacent digit together with the separator.
    if(event.inputType==='deleteContentBackward'&&value[start-1]===' ')input.setSelectionRange(start-2,start);
    if(event.inputType==='deleteContentForward'&&value[start]===' ')input.setSelectionRange(start,start+2);
  });
  input.addEventListener('input',()=>{
    const value=input.value,formatted=formatTTN(value);
    if(value===formatted)return;
    const caret=formatTTN(value.slice(0,input.selectionStart)).length;
    input.value=formatted;
    input.setSelectionRange(caret,caret);
  });
}
function payoutControl(l){
  if(outcomeFor(l)==='post_refused'&&(l.return_fee??refusalFee)>0){
    const settled=!!l.return_settled_at;
    const title=(settled?'Погашено '+new Date(l.return_settled_at).toLocaleDateString('uk-UA',{timeZone:'Europe/Kyiv'})+'. Натисніть тричі, щоб скасувати':'Погасити повернення')+' · '+cash(l.return_fee??refusalFee);
    return '<button type="button" class="payout" data-payout="'+escape(l.id)+'" aria-pressed="'+settled+'" aria-label="'+escape(title)+'" title="'+escape(title)+'"><span role="status"></span></button>';
  }
  if(outcomeFor(l)!=='received')return '';
  const paid=!!l.dropper_paid_at,number=formatTTN(l.ttn);
  const marked=paid?' · Позначено '+new Date(l.dropper_paid_at).toLocaleDateString('uk-UA',{timeZone:'Europe/Kyiv'}):'';
  const title=(paid?'Дропер оплатив. Натисніть тричі, щоб зняти позначку':'Позначити виплату дропера')+' · ТТН '+number+marked;
  return '<button type="button" class="payout" data-payout="'+escape(l.id)+'" aria-pressed="'+paid+
    '" aria-label="Дропер оплатив, ТТН '+escape(number)+marked+'" title="'+escape(title)+'"><span role="status"></span></button>';
}
let payoutClicks=null;
function resetPayoutClicks(){
  if(!payoutClicks)return;
  clearTimeout(payoutClicks.timer);
  payoutClicks.button.querySelector('span').textContent='';
  payoutClicks=null;
}
function confirmPayoutRemoval(button){
  const count=payoutClicks?.button===button?payoutClicks.count+1:1;
  resetPayoutClicks();
  if(count===3)return true;
  button.querySelector('span').textContent=count===1?'Ще 2 натискання':'Ще 1 натискання';
  payoutClicks={button,count,timer:setTimeout(resetPayoutClicks,3000)};
  return false;
}
document.addEventListener('click',event=>{
  if(payoutClicks&&!payoutClicks.button.contains(event.target))resetPayoutClicks();
},true);
window.addEventListener('blur',resetPayoutClicks);
function deliveryCell(l){
  const start='<td class="delivery"><span class="delivery-label">Нова пошта</span>';
  if(!validTTN(l.ttn)){
    const paste=l.status==='completed'?'<button type="button" class="paste-ttn" data-ttn="'+escape(l.id)+'" data-paste-ttn '+
      'aria-haspopup="dialog" aria-controls="quick-ttn" aria-label="Вставити ТТН з буфера — '+escape(l.name)+'" title="Вставити ТТН з буфера">'+
      '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+
      '<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M8 5H5v16h14V5h-3M9 12h6M9 16h6"/></svg></button>':'';
    return start+'<span class="ttn-actions"><button type="button" class="add-ttn" data-ttn="'+escape(l.id)+'" aria-haspopup="dialog" aria-controls="quick-ttn" '+
      'aria-label="Немає ТТН. Додати ТТН — '+escape(l.name)+'" title="Додати ТТН">'+
      '<svg aria-hidden="true" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 2v12M2 8h12"/></svg>Немає ТТН</button>'+paste+'</span></td>';
  }
  const error=l.tracking_error,status=l.delivery_status;
  const label=status||(error?(error.startsWith('Номер не знайдено')?'ТТН не знайдено':'Не вдалося перевірити'):
    state.tracking?'Очікує перевірки':'Перевірку вимкнено');
  let style='neutral';
  if(error)style='warning';
  else if(status){
    const outcome=outcomeFor(l);
    if(outcome==='post_refused'||/скасован|видален/iu.test(status))style='refused';
    else if(outcome==='received')style='delivered';
    else if(deliveryDetail(l)==='review')style='warning';
    else if(deliveryDetail(l)==='at_branch')style='arrival';
    else if(outcome==='transit')style='transit';
  }
  const note=status&&error?'<small class="stale">Не вдалося оновити</small>':'';
  const days=daysAtBranch(l,rowsDay||today());
  const ageTitle=days>0?'У відділенні: '+waitLabel(days)+' · з '+stamp(l.branch_since)+' (за київським часом)':'';
  const age=days>0?'<span class="arrival-days" role="img" aria-label="'+escape(ageTitle)+'" title="'+escape(ageTitle)+'">'+days+'</span>':'';
  const statusClass=days>=2?'delivery-status long-wait':'delivery-status';
  return start+'<span class="'+statusClass+'"><span class="parcel '+style+'">'+escape(label)+'</span>'+age+'</span>'+note+'</td>';
}
function deliveryLine(l){
  if(!validTTN(l.ttn))return '';
  const error=l.tracking_error;
  const fallback=state.tracking?'Очікує перевірки':'Деморежим';
  const status=l.delivery_status||error||fallback;
  const warning=error&&l.delivery_status?' · Не вдалося оновити':'';
  return '<small class="shipping">ТТН '+escape(l.ttn)+'<span class="'+(error?'warn':l.delivery_status?'known':'')+'">'+
    escape(status)+warning+'</span></small>';
}
function stat(label,value,cls=''){
  return '<span class="'+cls+'"><small>'+label+'</small>'+value+'</span>';
}
const importButton=$('#sync-products'),importStatus=$('#import-message');
let importSequence=0,productLinks=[];
importButton.onclick=()=>syncProducts(false);
async function syncProducts(automatic){
  if(importButton.hidden||importButton.disabled||!state.loaded)return;
  const seq=++importSequence;
  importButton.disabled=true;
  importStatus.className='';
  importStatus.textContent=automatic?'':'Перевіряємо підключені сайти…';
  try{
    const {active,results,links}=await api('/api/products/sync',{method:'POST',body:JSON.stringify({automatic}),signal:AbortSignal.timeout(120000)});
    if(seq!==importSequence)return;
    productLinks=links;
    const added=results.filter(r=>r.created).length,updated=results.filter(r=>r.updated).length;
    const issues=results.filter(r=>r.error).map(r=>r.origin+' — '+r.error);
    const messages=[];
    if(!automatic&&!active)messages.push('Підключіть лендінг у «Налаштуваннях», щоб товари додавалися автоматично.');
    if(added)messages.push('Додано товарів — '+added+'.');
    if(updated)messages.push('Заповнено відсутні ціни продажу ('+updated+').');
    if(issues.length)importStatus.className='warning';
    importStatus.textContent=[...messages,...issues].join('\n');
    if(added||updated||links.some(link=>!productById(link.product_id)))requestSync();
    renderCatalog();
  }catch(e){
    if(seq!==importSequence)return;
    importStatus.className='warning';
    importStatus.textContent='Не вдалося імпортувати товари. '+e.message;
  }finally{
    if(seq===importSequence)importButton.disabled=false;
  }
}
const packageIcon='<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linejoin="round" stroke-width="1.7"><path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5"/></svg>';
const trashIcon='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V3h6v3M5 6l1 14a1 1 0 0 0 1 1h10a1 1 0 0 0 1-1l1-14M10 10v7m4-7v7"/></svg>';
function renderCatalog(){
  $('#merge-products').disabled=state.products.length<2;
  const q=$('#find-product').value.toLocaleLowerCase('uk').trim();
  $('#product-count').textContent=state.products.length;
  const products=state.products.filter(p=>p.name.toLocaleLowerCase('uk').includes(q));
  $('#no-products').hidden=products.length>0;
  $('.catalog-table').hidden=!products.length;
  $('#no-products').textContent=state.products.length?'Товарів за запитом немає.':'Додайте свій перший товар.';
  $('#products').innerHTML=products.map(p=>{
    const g=state.grouped.get(p.id);
    const delta=diff(p.sale_price,p.cost_price,1);
    const sites=productLinks.filter(link=>link.product_id===p.id)
      .map(link=>'<small class="product-site">'+escape(link.origin.replace('https://',''))+'</small>').join('');
    const profit=profitAmount(g),id=escape(p.id),name=escape(p.name);
    const cost=p.cost_price==null?'<button type="button" class="price-needed" data-edit="'+id+'" aria-label="Вказати закупівлю — '+name+'">Вказати</button>':cash(p.cost_price);
    const variants=p.price_variants?.length?'<small>Варіантів за ціною · '+(p.price_variants.length+1)+'</small>':'';
    return '<tr><td><div class="catalog-name">'+packageIcon+'<div><strong>'+name+'</strong>'+sites+variants+'</div></div></td>'+
      '<td data-label="Продаж">'+cash(p.sale_price)+'</td><td data-label="Закупівля">'+cost+'</td>'+
      '<td data-label="Повернення"><button type="button" class="return-fee" data-edit="'+id+'" aria-label="Змінити вартість повернення — '+name+'">'+cash(p.return_fee??refusalFee)+'</button></td>'+
      '<td data-label="Різниця" class="'+tone(delta)+'">'+cash(delta)+'</td>'+
      '<td data-label="Продано">'+(g?.units||0)+' шт.</td>'+
      '<td data-label="Прибуток"><span class="catalog-profit '+(profit?tone(profit):'')+'">'+cash(profit)+'</span></td>'+
      '<td><div class="item-actions"><button class="secondary" type="button" data-edit="'+id+'" title="Змінити" aria-label="Змінити '+name+'">'+editIcon+'</button>'+
      '<button class="secondary remove-item" type="button" data-delete="'+id+'" title="Видалити" aria-label="Видалити '+name+'">'+trashIcon+'</button></div></td></tr>';
  }).join('');
}
function profitAmount(a){
  if(ads.error)return null;
  if(!a)return 0;
  return a.received&&a.incomplete===a.received&&!a.refusals?null:a.profit;
}
const inTransit=a=>a.transit&&a.transit===a.missingMargin?null:a.transitMargin;
function financialStats(money,groups,reviewCount){
  $('#in-transit').textContent=cash(inTransit(money));
  const profit=profitAmount(money);
  $('#profit').textContent=cash(profit);
  $('#profit').className=tone(profit);
  const warnings=[];
  if(ads.error)warnings.push(ads.error);
  if(reviewCount)warnings.push('Потребують перевірки — '+reviewCount+' ТТН. Продажі й втрати за ними не зараховано.');
  if(money.incomplete)warnings.push('Отримано без повних цін — '+money.incomplete+'. Прибуток враховує лише відомі різниці та всі відмови на пошті.');
  if(money.missingMargin)warnings.push('Не враховано в маржі через відсутню ціну продажу або закупівлі — '+money.missingMargin+'.');
  $('#missing-cost').hidden=!warnings.length;
  $('#missing-cost').textContent=warnings.join(' ');
  $('#sales-report').innerHTML=[...groups.values()].sort((a,b)=>b.units-a.units||b.transitMargin-a.transitMargin).map(g=>
    '<div class="product-line"><strong>'+escape(productById(g.id)?.name||g.name)+'</strong>'+stat('Продано',g.units+' шт.')+
    stat('Повна маржа',cash(g.fullMargin))+stat('Втрати на пошті',g.loss?'−'+cash(g.loss):cash(0),g.loss?'negative':'')+
    stat('Реклама',cash(ads.error?null:g.ads))+stat('Прибуток',cash(profitAmount(g)),tone(profitAmount(g)))+'</div>').join('')||'<p>За вибраними умовами немає даних про товари.</p>';
}
$('#find-product').oninput=renderCatalog;
const mergeDialog=$('#merge-dialog'),mergeForm=$('#merge-form');
const mergeTarget=$('#merge-target'),mergeSource=$('#merge-source'),mergeConfirm=$('#merge-confirm');
let mergeItems=[],merging=false;
function mergeItem(field){return mergeItems.find(p=>p.id===field.value);}
function showMerge(){
  const target=mergeItem(mergeTarget),source=mergeItem(mergeSource);
  for(const opt of mergeSource.options)opt.disabled=!!target&&opt.value===target.id;
  for(const opt of mergeTarget.options)opt.disabled=!!source&&opt.value===source.id;
  const counts=p=>statsRows.reduce((sum,row)=>sum+(row.product_id===p.id?Number(row.total):0),0);
  const spend=p=>ads.rows().reduce((sum,row)=>sum+(row.items[p.id]||0),0);
  const detail=p=>p?[p.name,'Закупівля '+cash(p.cost_price)+' · Заявок '+counts(p)+' · Реклама '+(ads.error?'—':cash(spend(p)/100)),
    ...(p.price_variants||[]).map(row=>cash(row.sale_price)+' → '+cash(row.cost_price)),
    ...productLinks.filter(link=>link.product_id===p.id).map(link=>link.origin)].join('\n'):'';
  $('#merge-keep').textContent=detail(target);
  $('#merge-move').textContent=detail(source);
  $('#merge-error').textContent=ads.error?'Не вдалося завантажити рекламу. Оновіть сторінку.':'';
  mergeConfirm.disabled=merging||!target||!source||target===source||!!ads.error;
  $('#merge-summary').textContent=mergeConfirm.disabled?'':'Разом за весь час · Заявок '+(counts(target)+counts(source))+
    ' · Реклама '+cash((spend(target)+spend(source))/100);
}
$('#merge-products').onclick=()=>{
  mergeItems=state.products.map(p=>({...p}));
  for(const select of [mergeTarget,mergeSource]){
    select.replaceChildren(new Option('Виберіть товар',''),...mergeItems.map(p=>new Option(p.name,p.id)));
  }
  showMerge();
  mergeDialog.showModal();mergeDialog.scrollTop=0;
};
mergeForm.onchange=showMerge;
$('#merge-cancel').onclick=$('#merge-close').onclick=()=>{if(!merging)mergeDialog.close();};
mergeDialog.oncancel=e=>{if(merging)e.preventDefault();};
mergeForm.onsubmit=async e=>{
  e.preventDefault();
  const target=mergeItem(mergeTarget),source=mergeItem(mergeSource);
  if(merging||mergeConfirm.disabled||!target||!source||source.id===target.id)return;
  if(!window.confirm('Приєднати «'+source.name+'» до «'+target.name+'»?\n\nУ каталозі залишиться «'+target.name+'». Розділити картки автоматично не вийде.'))return;
  merging=true;
  for(const el of mergeForm.elements)el.disabled=true;
  $('#merge-error').textContent='';
  try{
    const result=await post('/api/products/merge',{source:source.id,sourceVersion:source.version,target:target.id,targetVersion:target.version,confirm:true});
    if(!state.loaded)return;
    mergeDialog.close();
    resetLists();
    $('#find-product').value='';
    productLinks=productLinks.map(s=>s.product_id===source.id?{...s,product_id:target.id}:s);
    importStatus.className='';
    importStatus.textContent='Картки об’єднано. Перенесено заявок — '+result.leads+', сайтів — '+result.sites+', днів із рекламою — '+result.days+'.';
    await load();
    refreshSites();
  }catch(err){$('#merge-error').textContent=err.message;}
  finally{
    merging=false;
    for(const el of mergeForm.elements)el.disabled=false;
  }
};
function showDifference(output,amount,cost,count,label){
  const gap=diff(amount,cost,count);
  output.hidden=gap==null;
  output.innerHTML=gap==null?'':
    '<span>'+(label??'Закупівля '+cash(count*cost)+' · різниця')+'</span><strong class="'+tone(gap)+'">'+cash(gap)+'</strong>';
}
const variantsList=$('#price-variants');
function appendVariant(variant={}){
  const row=document.createElement('div');
  row.className='variant-row';
  row.innerHTML='<label>Продаж, грн/шт.<input type="number" min="0" max="100000000" step="1" required></label>'+
    '<label>У дропера, грн/шт.<input type="number" min="0" max="100000000" step="1" required></label>'+
    '<button type="button" class="ghost" aria-label="Прибрати варіант" title="Прибрати варіант">'+trashIcon+'</button>';
  const [sale,cost]=row.querySelectorAll('input');
  sale.value=variant.sale_price??'';
  cost.value=variant.cost_price??'';
  row.querySelector('button').onclick=()=>{
    row.remove();productDirty=true;calculateProduct();
    $('#add-variant').focus();
  };
  variantsList.append(row);
  return sale;
}
function fillVariants(p){
  variantsList.replaceChildren();
  for(const row of p?.price_variants||[])appendVariant(row);
}
$('#add-variant').onclick=()=>{
  productDirty=true;
  appendVariant().focus();
  calculateProduct();
};
function calculateProduct(){
  $('#variant-error').textContent='';
  const label=variantsList.childElementCount?'Різниця за основною ціною':'Різниця за штуку';
  showDifference($('#unit-profit'),decimal(pf.sale_price),decimal(pf.cost_price),1,label);
}
function editProduct(p=null){
  productDirty=false;$('#product-changed').hidden=true;productForm.querySelector('.primary').disabled=false;
  productForm.reset();state.productEditing=p;
  fillVariants(p);
  $('#product-title').textContent=p?'Змінити товар':'Новий товар';
  $('#product-error').textContent='';
  if(p){
    pf.name.value=p.name;pf.sale_price.value=p.sale_price??'';pf.cost_price.value=p.cost_price??'';
    pf.return_fee.value=p.return_fee??'';
  }else if(dialog.open){
    pf.name.value=state.editing?.product||f.product.value;
    if(f.total.value!==''&&Number(f.quantity.value)>0)pf.sale_price.value=Math.round(Number(f.total.value)/Number(f.quantity.value));
    pf.cost_price.value=f.unit_cost.value;
  }
  calculateProduct();productDialog.showModal();productDialog.scrollTop=0;
}
const deleteDialog=$('#delete-dialog'),confirmDelete=$('#confirm-delete');
let deleting=null;
$('#products').onclick=e=>{
  const button=e.target.closest('[data-edit],[data-delete]');
  if(!button)return;
  const item=productById(button.dataset.edit||button.dataset.delete);
  if(!item)return;
  if(button.dataset.edit){
    editProduct(item);
    if(button.classList.contains('return-fee')){pf.return_fee.focus();pf.return_fee.select();}
    return;
  }
  deleting=item;
  $('#delete-name').textContent=item.name;
  $('#delete-error').textContent='';
  confirmDelete.disabled=false;
  deleteDialog.showModal();
};
$('#cancel-delete').onclick=()=>deleteDialog.close();
deleteDialog.oncancel=e=>{if($('#cancel-delete').disabled)e.preventDefault();};
deleteDialog.onclose=()=>{deleting=null;$('#delete-name').textContent='';};
confirmDelete.onclick=async()=>{
  const item=deleting;
  if(!item||confirmDelete.disabled)return;
  confirmDelete.disabled=true;$('#cancel-delete').disabled=true;
  $('#delete-error').textContent='';
  try{
    await api('/api/products/'+item.id,{method:'DELETE',body:JSON.stringify({version:item.version})});
    if(!state.loaded)return;
    deleteDialog.close();
    state.products=state.products.filter(p=>p.id!==item.id);
    renderCatalog();
    $('#find-product').focus({preventScroll:true});
    await load();
  }catch(error){
    $('#delete-error').textContent=error.message;
    if(error.status===409)await load();
    else confirmDelete.disabled=false;
  }finally{$('#cancel-delete').disabled=false;}
};
$('#add-product').onclick=$('#inline-product').onclick=()=>editProduct();
$('#cancel-product').onclick=$('#close-product').onclick=()=>productDialog.close();
productForm.oninput=calculateProduct;
productForm.onsubmit=async e=>{
  e.preventDefault();
  const old=state.productEditing,save=productForm.querySelector('.primary');
  const v={name:pf.name.value.trim(),sale_price:decimal(pf.sale_price),cost_price:decimal(pf.cost_price),return_fee:decimal(pf.return_fee)??refusalFee,version:old?.version};
  v.price_variants=Array.from(variantsList.children,row=>{
    const [sale,cost]=row.querySelectorAll('input');
    return {sale_price:decimal(sale),cost_price:decimal(cost)};
  });
  const error=priceVariantsError(v.sale_price,v.price_variants);
  $('#product-error').textContent='';
  if(error){
    $('#variant-error').textContent=error;
    $('#variant-error').scrollIntoView({block:'nearest'});
    return;
  }
  save.disabled=true;
  try{
    const {product}=await api('/api/products'+(old?'/'+old.id:''),{method:old?'PATCH':'POST',body:JSON.stringify(v)});
    state.products=state.products.filter(p=>p.id!==product.id).concat(product).sort((a,b)=>a.name.localeCompare(b.name,'uk'));
    $('#find-product').value='';renderCatalog();productDialog.close();
    if(dialog.open){leadDirty=true;fillProducts(product.id);chooseProduct();}
    else load();
  }catch(err){$('#product-error').textContent=err.message;}
  finally{save.disabled=false;}
};
function fillProducts(id){
  f.product_id.replaceChildren(new Option(state.editing?'Без прив’язки':'Ввести назву вручну',''),
    ...state.products.map(p=>new Option(p.name,p.id)));
  f.product_id.value=productById(id)?id:'';
  showProductFields();
}
function showProductFields(){
  const custom=!f.product_id.value&&!state.editing;
  $('#free-label').hidden=!custom;
  f.product.required=custom;f.product.disabled=!custom;
  $('#inline-product').hidden=!!f.product_id.value;
  const product=productById(f.product_id.value);
  $('#variant-choice').hidden=!product?.price_variants?.length;
  orderVariant.replaceChildren();
  if(product?.price_variants?.length){
    const other=new Option('Інша ціна','');
    other.disabled=true;
    orderVariant.append(other,...[product,...product.price_variants].map(p=>new Option(cash(p.sale_price)+' за шт.',String(p.sale_price))));
  }
}
const orderVariant=$('#order-variant');
let manualCost=false;
function currentCatalogCost(){
  return catalogCost(productById(f.product_id.value),decimal(f.total),decimal(f.quantity));
}
function showVariantMatch(){
  const hint=$('#cost-hint');
  hint.hidden=true;
  if($('#variant-choice').hidden)return;
  const cost=currentCatalogCost();
  orderVariant.value=cost==null?'':String(decimal(f.total)/decimal(f.quantity));
  const actual=decimal(f.unit_cost);
  if(cost!=null&&cost===actual)return;
  hint.hidden=false;
  $('#cost-message').textContent=cost==null?'Ціни за штуку немає серед варіантів. Перевірте суму й закупівлю.':
    actual==null?'У каталозі є закупівля для цієї ціни.':'Закупівля в каталозі відрізняється.';
  $('#apply-cost').hidden=cost==null;
  $('#apply-cost').textContent='Взяти з каталогу · '+cash(cost);
}
function applyCatalogCost(){
  f.unit_cost.value=currentCatalogCost()??'';
  manualCost=false;leadDirty=true;
  calculateOrder();
}
$('#apply-cost').onclick=applyCatalogCost;
orderVariant.onchange=()=>{
  if(!orderVariant.value||!f.quantity.reportValidity())return showVariantMatch();
  f.total.value=Number(orderVariant.value)*Number(f.quantity.value);
  rememberSale();
  applyCatalogCost();
};
let saleBasis=null;
function rememberSale(){
  const quantity=Number(f.quantity.value),total=decimal(f.total);
  saleBasis=quantity>0&&total!=null?{total,quantity}:null;
}
function calculateOrder(){
  showVariantMatch();
  if(state.editing){
    const summary=$('#lead-info [data-order-total]');
    if(summary)summary.textContent=(f.quantity.value||'—')+' шт.'+(f.total.value===''?'':' · '+cash(decimal(f.total)));
  }
  showDifference($('#order-profit'),decimal(f.total),decimal(f.unit_cost),Number(f.quantity.value));
}
function chooseProduct(){
  showProductFields();
  const p=productById(f.product_id.value);
  if(!state.editing || f.total.value==='')f.total.value=p?.sale_price!=null?p.sale_price*Number(f.quantity.value):'';
  manualCost=false;
  f.unit_cost.value=currentCatalogCost()??'';
  rememberSale();
  calculateOrder();
}
f.product_id.onchange=chooseProduct;
f.quantity.oninput=()=>{
  const item=productById(f.product_id.value);
  const quantity=Number(f.quantity.value);
  if(f.quantity.validity.valid){
    if(saleBasis)f.total.value=Math.round(saleBasis.total*quantity/saleBasis.quantity);
    else if(item?.sale_price!=null&&!item.price_variants?.length)f.total.value=item.sale_price*quantity;
  }
  calculateOrder();
};
f.total.oninput=()=>{
  rememberSale();
  if(!manualCost&&!$('#variant-choice').hidden)f.unit_cost.value=currentCatalogCost()??'';
  calculateOrder();
};
f.unit_cost.oninput=()=>{manualCost=f.unit_cost.value!=='';calculateOrder();};
function shipping(){
  const l=state.editing,ttn=f.ttn.value.replace(/[\s-]/g,'');
  const saved=!!ttn && l?.ttn===ttn;
  const valid=validTTN(ttn);
  f.ttn.setCustomValidity(ttn&&!valid?'Введіть 14 цифр ТТН Нової пошти.':'');
  $('#track-actions').hidden=!valid;
  $('#refresh-ttn').hidden=!saved||!state.tracking;
  const out=$('#shipping-status');
  const parts=[];
  out.classList.toggle('warn',!!(saved&&l.tracking_error));
  if(saved&&l.delivery_status)parts.push('Доставка · '+l.delivery_status+(l.delivery_code?' (код НП '+l.delivery_code+')':''));
  if(saved&&deliveryDetail(l)==='review')parts.push('Уточніть статус ТТН. Продаж і втрати не зараховано.');
  if(saved&&l.checked_at)parts.push('Перевірено '+new Date(l.checked_at).toLocaleString('uk-UA',{timeZone:'Europe/Kyiv'}));
  if(saved&&l.tracking_error)parts.push(l.tracking_error);
  if(ttn&&!valid)parts.push('Потрібно 14 цифр.');
  else if(valid&&!state.tracking&&!parts.length)parts.push('У демо запити до Нової пошти вимкнені.');
  else if(valid&&!saved&&state.tracking)parts.push('CRM перевірить ТТН після збереження.');
  else if(valid&&!parts.length)parts.push('Очікує перевірки.');
  out.textContent=parts.join('\n');
}
f.ttn.oninput=()=>{$('#copy-result').textContent='';shipping();};
$('#copy-ttn').onclick=async()=>{
  const number=f.ttn.value.replace(/[\s-]/g,'');
  if(!validTTN(number))return;
  const result=$('#copy-result');
  try{
    await navigator.clipboard.writeText(number);
    result.textContent='ТТН скопійовано.';
  }catch{
    f.ttn.focus();f.ttn.select();
    result.textContent='Номер виділено. Скопіюйте його через меню або Ctrl+C.';
  }
};
$('#refresh-ttn').onclick=async e=>{
  const button=e.currentTarget,current=state.editing;
  if(!current?.ttn)return;
  button.disabled=true;$('#shipping-status').textContent='Перевіряємо…';
  try{
    const {lead}=await post('/api/leads/'+current.id+'/track',{});
    if(current===state.editing){
      for(const key of ['delivery_status','delivery_code','tracking_error','checked_at'])current[key]=lead[key];
      shipping();requestSync();
    }
  }catch(err){if(current===state.editing)$('#shipping-status').textContent=err.message;}
  finally{button.disabled=false;}
};

const recipientFields=['recipient_name','recipient_city','recipient_phone','recipient_branch'];
const city=f.recipient_city,branch=f.recipient_branch;
const settlementRefs=new Map();
function directoryPicker(input,id,search,choose){
  const results=$('#'+id+'-results'),list=$('#'+id+'-options'),message=$('#'+id+'-message');
  const retry=$('#'+id+'-retry');
  let timer,request,index=-1,pending=false;
  function close(){
    clearTimeout(timer);
    request?.abort();
    pending=false;
    index=-1;
    results.hidden=true;
    list.replaceChildren();
    message.textContent='';
    retry.hidden=true;
    list.removeAttribute('aria-busy');
    input.setAttribute('aria-expanded','false');
    input.removeAttribute('aria-activedescendant');
  }
  function select(name){
    const previous=input.value;
    input.focus();
    close();
    input.value=name;
    leadDirty=true;
    choose?.(name,previous);
    input.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function lookup(query,delay=250){
    close();
    pending=true;
    timer=setTimeout(async()=>{
      request=new AbortController();
      const {signal}=request;
      results.hidden=false;
      list.setAttribute('aria-busy','true');
      message.textContent='Шукаємо в довіднику Нової пошти…';
      try{
        const names=await search(query,AbortSignal.any([signal,AbortSignal.timeout(15000)]));
        if(signal.aborted)return;
        const demo=isPreview?'Демо · ':'';
        message.textContent=demo+(names.length?(id==='city'?'Оберіть населений пункт · звірте область':'Оберіть відділення або уточніть номер чи адресу')+' · '+names.length:
          isPreview&&id==='city'?'Спробуйте Камянець, Королево або Київ — у демо є лише приклади.':
          id==='city'?'Місто чи село не знайдено. Скоротіть назву або введіть адресу вручну.':
          'Відділення не знайдено. Перевірте номер, адресу та вибране місто. Можна ввести вручну.');
        retry.hidden=!!names.length;
        names.forEach((name,i)=>{
          const option=document.createElement('div');
          option.id=id+'-option-'+i;
          option.setAttribute('role','option');
          option.setAttribute('aria-selected','false');
          option.textContent=name;
          option.onclick=()=>select(name);
          list.append(option);
        });
        input.setAttribute('aria-expanded',String(!!names.length));
      }catch(error){
        if(!signal.aborted){
          message.textContent=error.message+' Можна повторити пошук або ввести адресу вручну.';
          retry.hidden=false;
        }
      }finally{if(!signal.aborted){pending=false;list.removeAttribute('aria-busy');}}
    },delay);
  }
  input.addEventListener('keydown',event=>{
    const options=list.children;
    if(event.key==='Escape'&&!results.hidden){event.preventDefault();event.stopPropagation();close();return;}
    if(event.key==='Enter'){
      event.preventDefault();
      if(index>=0)options[index].click();
      else if(options.length===1)options[0].click();
      else if(!pending&&!options.length&&(id==='branch'||input.value.trim().length>=2))lookup(input.value.trim(),0);
      return;
    }
    if(!options.length||!['ArrowDown','ArrowUp'].includes(event.key))return;
    event.preventDefault();
    if(index>=0)options[index].setAttribute('aria-selected','false');
    index=event.key==='ArrowDown'?(index+1)%options.length:index<=0?options.length-1:index-1;
    const selected=options[index];
    selected.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',selected.id);
    selected.scrollIntoView({block:'nearest'});
  });
  list.addEventListener('mousedown',event=>event.preventDefault());
  retry.onclick=()=>{
    input.focus();
    lookup(input.value.trim(),0);
  };
  dialog.addEventListener('focusin',event=>{if(event.target!==input&&!results.contains(event.target))close();});
  dialog.addEventListener('close',close);
  return {close,lookup};
}
const directoryCache=createDirectoryCache();
async function directoryLookup(path,query,signal,ref){
  const key=JSON.stringify([path,ref||'',query.toLocaleLowerCase('uk')]);
  const cached=directoryCache.get(key);
  if(cached)return cached;
  const result=await requestDirectory(path,query,signal,ref);
  if(!signal.aborted)directoryCache.set(key,result);
  return result;
}
async function requestDirectory(path,query,signal,ref){
  const params=new URLSearchParams(ref?{ref,q:query}:{q:query});
  const timeout=AbortSignal.timeout(8500);
  try{
    return await api('/api/'+path+'?'+params,{signal:AbortSignal.any([signal,timeout])});
  }catch(error){
    if(signal.aborted||isPreview||state.demo||(!timeout.aborted&&![502,503,504].includes(error.status)))throw error;
  }
  // Only send directory fields to Nova Poshta. Never forward CRM headers or credentials.
  const directSignal=AbortSignal.any([signal,AbortSignal.timeout(5000)]);
  async function request(calledMethod,properties){
    directSignal.throwIfAborted();
    const response=await fetch('https://api.novaposhta.ua/v2.0/json/',{
      method:'POST',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      headers:{'Content-Type':'application/json'},signal:directSignal,
      body:JSON.stringify({apiKey:'',modelName:'Address',calledMethod,
        methodProperties:{Page:'1',Limit:'20',...properties}})
    });
    if(!response.ok)throw Error();
    const result=await response.json();
    if(!result.success||!Array.isArray(result.data))throw Error();
    const rows=calledMethod==='searchSettlements'&&result.data.length?result.data[0]?.Addresses:result.data;
    if(!Array.isArray(rows))throw Error();
    return rows;
  }
  try{
    if(!ref)return await findCities(query,request);
    const properties=branchProperties(ref,query.replace(/^№\s*/,''));
    return {branches:branchOptions(await request('getWarehouses',properties),properties)};
  }catch{
    throw Error('Не вдалося отримати відповідь від Нової пошти через CRM і напряму.');
  }
}
async function lookupCities(query,signal){
  query=settlementQuery(query);
  if(query.length<2)throw Error('Введіть хоча б дві літери назви.');
  const {cities,refs}=await directoryLookup('settlements',query,signal);
  if(!signal.aborted&&cities.length){
    cities.forEach((name,i)=>settlementRefs.set(name,refs?.[i]));
  }
  return cities;
}
const citiesPicker=directoryPicker(city,'city',lookupCities,(name,previous)=>{
  if(name!==previous){branch.value='';branchPicker.close();}
});
city.addEventListener('focus',()=>{
  if(city.value.trim().length>=2)citiesPicker.lookup(city.value.trim(),0);
});
city.addEventListener('input',()=>{
  citiesPicker.close();
  branchPicker.close();
  branch.value='';
  if(city.value.trim().length>=2)citiesPicker.lookup(city.value.trim());
});
const branchPicker=directoryPicker(branch,'branch',async(query,signal)=>{
  const name=city.value.trim();
  if(!name)throw Error('Спершу виберіть місто або село.');
  // Restore an exact directory match when reopening a saved address.
  if(!settlementRefs.has(name)){
    const term=settlementName(name);
    if(term.length>=2)await lookupCities(term,signal);
  }
  const ref=settlementRefs.get(name);
  if(!ref)throw Error('Для пошуку виберіть населений пункт зі списку.');
  const {branches}=await directoryLookup('branches',query,signal,ref);
  return branches;
});
branch.addEventListener('focus',()=>branchPicker.lookup('',0));
branch.addEventListener('input',()=>branchPicker.lookup(branch.value.trim()));
const recipientPhone=f.recipient_phone,samePhone=$('#same-phone');
const phoneHint='Введіть 9 цифр після +380. Наприклад, +380 50 744 03 15.';
const fullPhone=/^\+380 [1-9]\d \d{3} \d{2} \d{2}$/;
function validatePhone(input,value){
  input.setCustomValidity(!value||fullPhone.test(value)?'':phoneHint);
}
function phoneFits(value){
  if(!/^\+?[\d\s().-]*$/.test(value))return false;
  const digits=value.replace(/\D/g,'');
  return digits.length<=(digits.startsWith('0')?10:12);
}
function bindPhone(input){
  input.placeholder='+380 50 744 03 15';
  input.removeAttribute('maxlength');
  const replaceSelection=text=>input.value.slice(0,input.selectionStart)+text+input.value.slice(input.selectionEnd);
  function rejectPaste(event){
    event.preventDefault();
    input.setCustomValidity('Номер не вставлено. '+phoneHint);
    input.reportValidity();
  }
  input.addEventListener('paste',event=>{
    if(event.clipboardData&&!phoneFits(replaceSelection(event.clipboardData.getData('text').trim())))rejectPaste(event);
  });
  let previous;
  input.addEventListener('beforeinput',event=>{
    const {selectionStart:start,selectionEnd:end,value}=input;
    if(event.inputType?.startsWith('insert')&&event.data&&!phoneFits(replaceSelection(event.data))){
      if(event.inputType==='insertText')event.preventDefault();
      else rejectPaste(event);
      return;
    }
    previous={value,start,end};
    if(start!==end)return;
    if(event.inputType==='deleteContentBackward'&&value[start-1]===' ')input.setSelectionRange(start-2,start);
    if(event.inputType==='deleteContentForward'&&value[start]===' ')input.setSelectionRange(start,start+2);
  });
  input.addEventListener('input',()=>{
    const raw=input.value.trim(),formatted=formatPhone(raw);
    if(!phoneFits(raw)){
      input.value=previous?.value??input.defaultValue;
      if(previous)input.setSelectionRange(previous.start,previous.end);
      input.setCustomValidity(phoneHint);
      input.reportValidity();
      return;
    }
    previous=null;
    validatePhone(input,formatted);
    if(input.value===formatted)return;
    let remaining=input.value.slice(input.selectionStart).replace(/\D/g,'').length;
    let caret=formatted.length;
    while(caret&&remaining)if(/\d/.test(formatted[--caret]))remaining--;
    input.value=formatted;
    input.setSelectionRange(caret,caret);
  });
  form.addEventListener('reset',()=>{previous=null;input.setCustomValidity('');});
}
bindPhone(recipientPhone);
bindPhone(f.phone);
let previousRecipientPhone='';
function syncRecipientPhone(){
  const buyer=formatPhone(state.editing?.phone??f.phone.value);
  const valid=fullPhone.test(buyer);
  samePhone.disabled=!valid&&!samePhone.checked;
  if(samePhone.checked){
    recipientPhone.value=valid?buyer:'';
    recipientPhone.setCustomValidity('');
  }
}
samePhone.addEventListener('change',()=>{
  if(samePhone.checked)previousRecipientPhone=recipientPhone.value;
  else{
    recipientPhone.value=previousRecipientPhone;
    validatePhone(recipientPhone,previousRecipientPhone);
  }
  syncRecipientPhone();
});
recipientPhone.addEventListener('input',()=>{
  samePhone.checked=false;
  syncRecipientPhone();
});
f.phone.addEventListener('input',syncRecipientPhone);
let historyTimer,historyRequest=0;
f.phone.addEventListener('input',()=>{
  const request=++historyRequest,box=$('#buyer-history');
  clearTimeout(historyTimer);
  box.replaceChildren();
  const phone=formatPhone(f.phone.value).replace(/\s/g,'');
  if(!/^\+380[1-9]\d{8}$/.test(phone))return;
  box.textContent='Перевіряємо історію…';
  historyTimer=setTimeout(async()=>{
    try{
      const history=await post('/api/buyer-history',{phone});
      if(request===historyRequest)box.innerHTML=historyBadges(history)||'За цим номером немає заявок зі статусом «Не замовив», отриманих посилок або повернень.';
    }catch{
      if(request===historyRequest)box.textContent='Не вдалося перевірити історію номера.';
    }
  },300);
});
function fillLead(lead){
  clearTimeout(historyTimer);
  historyRequest++;
  $('#buyer-history').innerHTML=historyBadges(lead?.history);
  citiesPicker.close();branchPicker.close();
  leadDirty=false;$('#lead-changed').hidden=true;$('#copy-result').textContent='';
  state.editing=lead;form.reset();$('#form-error').textContent='';$('#new-fields').disabled=Boolean(lead);
  for(const key of recipientFields)f[key].value=lead?.[key]??'';
  recipientPhone.value=formatPhone(recipientPhone.value);
  previousRecipientPhone=recipientPhone.value;
  samePhone.checked=fullPhone.test(recipientPhone.value)&&recipientPhone.value===formatPhone(lead?.phone);
  syncRecipientPhone();
  $('#delete-test-lead').hidden=!lead;
  $('#new-fields').hidden=Boolean(lead);$('#lead-info').hidden=!lead;$('#dialog-title').textContent=lead?'Картка заявки':'Нова заявка';
  if(lead){
    const summary=document.createElement('span');
    summary.dataset.orderTotal='';
    $('#lead-info').replaceChildren(lead.name+' · '+formatPhone(lead.phone)+'\n'+lead.product+'\n'+lead.landing+' · ',summary,
      (Object.keys(lead.utm||{}).length?'\nUTM: '+Object.entries(lead.utm).map(([k,v])=>k+'='+v).join(' · '):'')+(lead.details?'\n'+lead.details:''));
    f.status.value=lead.status;f.notes.value=lead.notes;
  }
  for(const k of ['name','phone'])f[k].required=!lead;
  f.quantity.value=lead?.quantity??1;
  f.total.value=lead?.sale_total??'';f.unit_cost.value=lead?.unit_cost??'';
  manualCost=lead?.unit_cost!=null;
  f.ttn.value=formatTTN(lead?.ttn||'');
  fillProducts(lead?.product_id||'');rememberSale();calculateOrder();shipping();
}
function openLead(lead=null){
  fillLead(lead);
  dialog.showModal();dialog.scrollTop=0;
}
const quickTtn=$('#quick-ttn'),ttnForm=$('#quick-ttn-form'),ttnInput=ttnForm.elements.ttn;
const ttnError=$('#quick-ttn-error'),ttnSave=ttnForm.querySelector('.primary');
let ttnLead=null;
function openTtn(lead){
  ttnLead=lead;
  $('#ttn-history').innerHTML=historyBadges(lead.history);
  ttnForm.reset();
  ttnError.textContent='';
  $('#quick-ttn-order').textContent=lead.name+' · '+(productById(lead.product_id)?.name||lead.product);
  quickTtn.showModal();
  ttnInput.focus();
}
$('#quick-ttn-close').onclick=$('#quick-ttn-cancel').onclick=()=>quickTtn.close();
quickTtn.oncancel=e=>{if(ttnInput.readOnly)e.preventDefault();};
quickTtn.onclose=()=>{
  ttnLead=null;
  ttnForm.reset();
  $('#quick-ttn-order').textContent='';
  ttnError.textContent='';
};
ttnInput.oninput=()=>{ttnError.textContent='';};
async function pasteTtn(){
  const lead=ttnLead,previous=ttnInput.value;
  let number;
  try{
    number=(await navigator.clipboard.readText()).replace(/[\s-]/g,'');
  }catch{
    number=null;
  }
  if(!quickTtn.open||lead!==ttnLead||ttnInput.readOnly||previous!==ttnInput.value)return;
  ttnInput.focus();
  if(number===null){
    ttnInput.select();
    ttnError.textContent='Немає доступу до буфера обміну. Натисніть Ctrl+V чи ⌘V або виберіть «Вставити» в меню поля.';
  }else if(!validTTN(number)){
    ttnError.textContent='Скопіюйте номер ТТН із 14 цифр і спробуйте ще раз.';
  }else{
    ttnInput.value=formatTTN(number);
    ttnError.textContent='';
  }
}
$('#paste-ttn').onclick=pasteTtn;
ttnForm.onsubmit=async e=>{
  e.preventDefault();
  const lead=ttnLead,ttn=ttnInput.value.replace(/[\s-]/g,'');
  if(!lead||ttnSave.disabled)return;
  if(!validTTN(ttn)){
    ttnError.textContent='Введіть 14 цифр ТТН Нової пошти.';
    ttnInput.focus();return;
  }
  ttnError.textContent='';
  ttnInput.readOnly=true;
  for(const button of ttnForm.querySelectorAll('button'))button.disabled=true;
  ttnSave.textContent='Зберігаємо…';
  try{
    const {status,notes,version}=lead;
    await api('/api/leads/'+lead.id,{method:'PATCH',body:JSON.stringify({ttn,status,notes,version})});
    if(!state.loaded||ttnLead!==lead)return;
    quickTtn.close();
    await load();
  }catch(error){
    if(!state.loaded||ttnLead!==lead)return;
    ttnError.textContent=error.status===409?'Заявку вже змінено. Закрийте вікно й перевірте актуальну ТТН.':error.message;
    if(error.status===409)await load();
  }finally{
    ttnInput.readOnly=false;
    for(const button of ttnForm.querySelectorAll('button'))button.disabled=false;
    ttnSave.textContent='Зберегти ТТН';
  }
};
$('#add').addEventListener('click',()=>openLead());
$('#rows').addEventListener('click',async e=>{
  const button=e.target.closest('button');
  if(!button)return;
  if(button.classList.contains('copy-phone'))return copyPhone(button);
  const lead=state.leads.find(l=>l.id===(button.dataset.id||button.dataset.change||button.dataset.ttn||button.dataset.payout));
  if(!lead||moving.has(lead.id))return;
  if(button.dataset.payout){
    const settlement=outcomeFor(lead)==='post_refused';
    const paid=settlement?!lead.return_settled_at:!lead.dropper_paid_at;
    if(!paid&&!confirmPayoutRemoval(button))return;
    moving.add(lead.id);button.disabled=true;
    try{
      await post('/api/leads/'+lead.id+(settlement?'/return-settlement':'/payout'),{paid,version:lead.version});
      if(state.loaded)showMoveMessage(settlement?(paid?'Погашено ':'Погашення скасовано · ')+cash(lead.return_fee??refusalFee):(paid?'Виплату позначено':'Позначку знято')+' · ТТН '+formatTTN(lead.ttn));
    }catch(err){
      if(err.status===409)await load();
      if(state.loaded){$('#page-error').textContent=err.message;$('#page-error').hidden=false;}
      return;
    }finally{moving.delete(lead.id);button.disabled=false;}
    await load();
    return;
  }
  if(button.dataset.ttn){
    openTtn(lead);
    if(button.hasAttribute('data-paste-ttn'))void pasteTtn();
    return;
  }
  if(button.dataset.id){openLead(lead);return;}
  const status=button.dataset.next;
  if(!['new','completed','cancelled'].includes(status))return;
  const index=state.leads.indexOf(lead);
  const currentQuery=lastQuery;
  moving.add(lead.id);
  const group=button.closest('.row-actions');
  for(const b of group.querySelectorAll('button'))b.disabled=true;
  try{
    await api('/api/leads/'+lead.id,{method:'PATCH',body:JSON.stringify({status,notes:lead.notes,version:lead.version})});
    if(!state.loaded)return;
    const notices={cancelled:'Заявка в розділі «Аналітика» → «Не замовили».',new:'Заявку повернуто в нові.'};
    if(notices[status])showMoveMessage(notices[status],status);
    else $('#move-message').textContent='';
  }catch(err){
    moving.delete(lead.id);
    if(err.status===409)await load();
    if(state.loaded){
      $('#page-error').textContent=err.message;
      $('#page-error').hidden=false;
    }
    for(const b of group.querySelectorAll('button'))b.disabled=false;
    return;
  }finally{
    moving.delete(lead.id);
  }
  // Never leave a row under the wrong status if the next refresh fails.
  lastQuery=null;
  await load();
  if(state.loaded && currentQuery===lastQuery && !dialog.open && document.activeElement===document.body){
    const actions=document.querySelectorAll('#rows [data-id]');
    (actions[Math.min(index,actions.length-1)]||$('#side-nav [aria-pressed="true"]')||$('#search')).focus({preventScroll:true});
  }
});
for(const id of ['close','cancel'])$('#'+id).addEventListener('click',()=>dialog.close());
const deleteTestLead=$('#delete-test-lead');
deleteTestLead.insertAdjacentHTML('afterbegin',trashIcon);
deleteTestLead.onclick=async()=>{
  const lead=state.editing,save=form.querySelector('button.primary');
  if(!lead||save.disabled||deleteTestLead.disabled)return;
  if(!window.confirm('Видалити цю заявку як тестову?\n\n'+lead.name+' · '+formatPhone(lead.phone)+'\n'+lead.product+
    '\n\nЗаявка зникне з CRM та статистики. Відновити її не вийде. Повідомлення в Telegram залишиться.'))return;
  deleteTestLead.disabled=save.disabled=true;
  $('#form-error').textContent='';
  try{
    await api('/api/leads/'+lead.id,{method:'DELETE',body:JSON.stringify({version:lead.version,confirmTest:true})});
    if(!state.loaded)return;
    if(state.editing===lead&&dialog.open)dialog.close();
    lastQuery=null;
    showMoveMessage('Тестову заявку видалено.');
    await load();
  }catch(e){
    if(state.editing===lead&&dialog.open)$('#form-error').textContent=e.message;
  }finally{deleteTestLead.disabled=save.disabled=false;}
};
form.addEventListener('submit',async e=>{
  if(deleteTestLead.disabled){e.preventDefault();return;}
  e.preventDefault();const button=form.querySelector('button.primary');button.disabled=true;$('#form-error').textContent='';
  try{
    const common={status:f.status.value,notes:f.notes.value,quantity:Number(f.quantity.value),product_id:f.product_id.value||null,unit_cost:decimal(f.unit_cost),ttn:ttnDigits(f.ttn.value)};
    for(const key of recipientFields)common[key]=f[key].value.trim();
    if(state.editing?.return_settled_at&&((state.editing.ttn||'')!==(common.ttn||'')||state.editing.product_id!==common.product_id)&&
      !confirm('Зміна ТТН або товару скине погашення повернення. Продовжити?'))return;
    if(state.editing?.dropper_paid_at&&state.editing.ttn!==common.ttn&&
      !confirm('Зміна ТТН зніме позначку про виплату дропера. Продовжити?'))return;
    let savedLead;
    if(state.editing)({lead:savedLead}=await api('/api/leads/'+state.editing.id,{method:'PATCH',body:JSON.stringify({...common,version:state.editing.version,sale_total:decimal(f.total)})}));
    else await post('/api/leads',{...common,name:f.name.value,phone:f.phone.value,product:f.product.value,total:decimal(f.total)});
    const created=!state.editing;
    const changed=!created && state.editing.status!==common.status;
    dialog.close();
    if(created){
      $('#search').value='';
      fromReport=false;
      if(common.status==='completed'){period={key:'all'};orderOutcome='';showReceived.checked=false;}
      selectQueue(common.status);
    }else{
      if(changed&&common.status==='post_refused'){
        showMoveMessage('Відмову на пошті враховано. Вартість повернення — '+cash(savedLead.return_fee??refusalFee)+'.',common.status);
      }else if(changed)$('#move-message').textContent='';
      lastQuery=null;load();
    }
  }catch(err){$('#form-error').textContent=err.message;}
  finally{button.disabled=false;}
});
const ads=initAds({api,state,today,stamp,cash,escape,load});
$('#summary-ads').onclick=()=>{
  const dates=selectedDates();
  ads.go(dates?.to||today());
  $('#ads-tab').click();
};
const summaryToggle=$('#summary-toggle');
summaryToggle.onclick=()=>{
  const details=$('#summary-details');
  details.hidden=!details.hidden;
  summaryToggle.setAttribute('aria-expanded',String(!details.hidden));
};
const summaryPlural=new Intl.PluralRules('uk');
function renderSummary(totals,adCost){
  const total=Object.values(totals).reduce((a,b)=>a+b,0);
  const answered=outcomeKeys.reduce((n,key)=>n+totals[key],0);
  const count=(n,one,few,many)=>numbers.format(n)+' '+({one,few,many}[summaryPlural.select(n)]||many);
  $('#summary-total').textContent=numbers.format(total);
  $('#summary-answered').textContent='Опрацьовано '+numbers.format(answered);
  $('#summary-transit').textContent=count(totals.transit,'замовлення','замовлення','замовлень');
  $('#summary-received').textContent=count(totals.received,'викуп','викупи','викупів');
  $('#ads-cost').textContent=ads.error?'—':(adCost?'−':'')+cash(adCost);
  $('#summary-cpl').textContent=!ads.error&&total?cash(Math.round(adCost*100/total)/100)+'/заявка':'Ціна заявки —';
}

api('/api/session').then(s=>s.authenticated?showWorkspace(s):showLogin()).catch(e=>{$('#loading').textContent=e.message;});
})();
