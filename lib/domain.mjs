import { createHash } from 'node:crypto';
export class AppError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}
export const statuses = { new: 'Нова', processing: 'У роботі', completed: 'Замовив', cancelled: 'Не замовив', post_refused: 'Відмова на пошті' };
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
export function text(value, max, min = 0) {
  if (typeof value !== 'string') throw new AppError(400, 'Перевірте текстові поля.');
  const v = value.trim();
  if (v.length < min || v.length > max || /[\u0000-\u001f\u007f]/.test(v)) throw new AppError(400, 'Перевірте довжину та вміст полів.');
  return v;
}
export function phone(value) {
  const digits = String(value || '').replace(/[\s()+.-]/g, '');
  const national = digits.startsWith('380') ? digits.slice(3) : digits.startsWith('0') ? digits.slice(1) : '';
  if (!/^[1-9]\d{8}$/.test(national)) throw new AppError(400, 'Вкажіть коректний український номер.');
  return '+380' + national;
}
export function sourceId(source, requestId) {
  const b = createHash('sha256').update(source + ':' + requestId.toLowerCase()).digest().subarray(0,16);
  b[6] = (b[6] & 15) | 0x50; b[8] = (b[8] & 63) | 0x80;
  const h = b.toString('hex');
  return [h.slice(0,8),h.slice(8,12),h.slice(12,16),h.slice(16,20),h.slice(20)].join('-');
}
export function intake(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400, 'Некоректна заявка.');
  const source = text(input.source, 64, 1);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(source) || !uuid(input.request_id)) throw new AppError(400, 'Потрібні джерело та ID заявки.');
  const quantity = input.quantity ?? 1, total = input.total ?? null;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 999 || (total !== null && (!Number.isSafeInteger(total) || total < 0 || total > 100000000))) throw new AppError(400, 'Перевірте кількість і суму.');
  const utm = {};
  for (const key of ['source','medium','campaign','content','term']) {
    if (input.utm?.[key]) utm[key] = text(input.utm[key], 160);
  }
  return { id: sourceId(source, input.request_id), source, landing: text(input.landing, 120, 1),
    product: text(input.product, 240, 1), name: text(input.name, 80, 2), phone: phone(input.phone),
    quantity, total, details: text(input.details || '', 500), utm, status: 'new', notes: '' };
}
export function edit(input) {
  if (!input || !Object.hasOwn(statuses, input.status) || !Number.isSafeInteger(input.version) || input.version < 1) throw new AppError(400, 'Перевірте статус і оновіть заявку.');
  const notes = typeof input.notes === 'string' ? input.notes.trim() : '';
  if (notes.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(notes)) throw new AppError(400, 'Коментар до 2000 символів.');
  const result={status:input.status,notes,version:input.version};
  for(const [field,max] of Object.entries({recipient_name:150,recipient_city:120,recipient_phone:24,recipient_branch:180})){
    if(!Object.hasOwn(input,field))continue;
    const value=text(input[field],max);
    result[field]=value&&field==='recipient_phone'?phone(value):value;
  }
  return result;
}
export function day(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Europe/Kyiv',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(value);
  return ['year','month','day'].map(k=>parts.find(p=>p.type===k).value).join('-');
}
export function range(params) {
  if(params.get('scope')==='all'&&!params.has('from')&&!params.has('to'))return {from:'0001-01-01',to:'9999-12-31'};
  const to = params.get('to') || day();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(Date.parse(to))) throw new AppError(400, 'Некоректна дата.');
  const from = params.get('from') || new Date(Date.parse(to)-29*86400000).toISOString().slice(0,10);
  const valid = d => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0,10) === d;
  if (!valid(from) || !valid(to) || from > to || Date.parse(to)-Date.parse(from)>365*86400000) throw new AppError(400, 'Оберіть коректний період до року.');
  return { from, to };
}
export function sameOrder(a,b) {
  // A landing may retry its original request after the operator adjusted the quantity.
  return (a.version>1||a.quantity===b.quantity)
    && ['source','landing','product','name','phone','total','details'].every(k=>a[k]===b[k])
    && ['source','medium','campaign','content','term'].every(k=>(a.utm?.[k]||'')===(b.utm?.[k]||''));
}
export function csvCell(value) {
  let s=String(value??''); if (/^[\s]*[=+\-@]/.test(s)) s="'"+s;
  return '"'+s.replaceAll('"','""')+'"';
}
