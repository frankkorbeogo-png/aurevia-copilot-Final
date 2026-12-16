import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=async f=>readFile(new URL('../'+f,import.meta.url),'utf8');
test('le calendrier affiche TradingView directement sans endpoint tiers',async()=>{
 const s=await read('news.js'),app=await read('app.js');
 assert.match(s,/embed-widget-events\.js/);assert.match(app,/page==='actualites'[\s\S]*?initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
 assert.match(s,/tradingview-widget-container/);assert.match(s,/locale:'fr'/);assert.match(s,/colorTheme:'dark'/);
 assert.doesNotMatch(s,/\/api\/economic-calendar|renderCalendarTable/);
 assert.match(s,/script\.onerror/);assert.match(s,/retry\.addEventListener\('click',load\)/);
});
test('le calendrier TradingView est mondial et affiche un état si le widget tarde',async()=>{
 const s=await read('news.js');assert.match(s,/importanceFilter:'-1,0,1'/);assert.doesNotMatch(s,/countryFilter:/);
 assert.match(s,/mount\.replaceChildren\(widget\)/);assert.match(s,/timer=setTimeout/);assert.match(s,/style\.height='min\(760px, 78vh\)'/);
});
test('le calendrier reste séparé du contexte macro',async()=>{const s=await read('news.js');assert.doesNotMatch(s,/api\/macro-context/);});
test('le cache PWA est versionné pour la mise à jour',async()=>{const s=await read('sw.js');assert.match(s,/aurevia-shell-v2\.4\.22/);});
test('aucune route de secours AUREVIA ne subsiste pour le calendrier',async()=>{const s=await read('netlify.toml');assert.doesNotMatch(s,/\/api\/economic-calendar/);});
