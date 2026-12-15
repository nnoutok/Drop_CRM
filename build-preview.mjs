import { readFile, writeFile } from 'node:fs/promises';
const read=p=>readFile(new URL(p,import.meta.url),'utf8');
const [html,css,app,preview,analytics,checklist,checkCss]=await Promise.all([
  'public/index.html','public/app.css','public/app.js','preview-api.js','public/analytics.js',
  'public/checklist.js','public/checklist.css'
].map(read));
const script=[analytics,checklist,preview,app.replace(/^import .* from '\.\/(?:analytics|checklist)\.js';$/gm,'')].join('\n');
const result=html.replace('<link rel="icon" href="/favicon.svg" type="image/svg+xml">','')
  .replace('<link rel="stylesheet" href="/app.css">','<style>'+css+'</style>')
  .replace('<link id="checklist-styles" rel="stylesheet" href="/checklist.css">',()=>'<style id="checklist-styles">'+checkCss+'</style>')
  .replace('<script type="module" src="/app.js"></script>','')
  .replace('class="brand" href="/"','class="brand" href="#"')
  .replace('</body>',()=>'<script type="module">'+script+'</script></body>');
await writeFile(new URL('ПЕРЕГЛЯД CRM.html',import.meta.url),result,'utf8');
console.log('Оновлено HTML-перегляд CRM.');
