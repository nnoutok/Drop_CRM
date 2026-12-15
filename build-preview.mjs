import { readFile, writeFile } from 'node:fs/promises';
const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const [html,css,app,preview]=await Promise.all(['public/index.html','public/app.css','public/app.js','preview-api.js'].map(read));
const result=html.replace('<link rel="icon" href="/favicon.svg" type="image/svg+xml">','')
  .replace('<link rel="stylesheet" href="/app.css">','<style>'+css+'</style>')
  .replace('<script src="/app.js" defer></script>','')
  .replace('class="brand" href="/"','class="brand" href="#"')
  .replace('</body>','<script>'+preview+'</script><script>'+app+'</script></body>');
await writeFile(new URL('ПЕРЕГЛЯД CRM.html',import.meta.url),result,'utf8');
console.log('Оновлено HTML-перегляд CRM.');