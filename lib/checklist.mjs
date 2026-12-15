import {AppError} from './domain.mjs';

export const defaultChecklist=[
  'Telegram-бот підключений, заявки приходять',
  'Meta Pixel підключений, Lead працює',
  'Швидкість завантаження перевірена',
  '5 рекламних креативів готові',
  'Сайт додано до Healthcheck'
].map(text=>({text,checked:false}));

export function checklistUpdate(input){
  if(!Number.isSafeInteger(input?.version)||input.version<1||!Array.isArray(input.items)||input.items.length>100)
    throw new AppError(400,'Перевірте список і його версію.');
  const items=input.items.map(item=>{
    if(typeof item?.text!=='string'||typeof item.checked!=='boolean')
      throw new AppError(400,'Перевірте пункти чеклиста.');
    const text=item.text.trim();
    if(!text||text.length>300||/[\u0000-\u001f\u007f]/.test(text))
      throw new AppError(400,'Назва пункту має містити до 300 символів.');
    return {text,checked:item.checked};
  });
  if(Buffer.byteLength(JSON.stringify(items))>14000)throw new AppError(400,'Список завеликий для збереження.');
  return {items,version:input.version};
}
export const checklistConflict=()=>new AppError(409,'Чеклист уже змінився на іншому пристрої. Оновіть список і повторіть дію.');
