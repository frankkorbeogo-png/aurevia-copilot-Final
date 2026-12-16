import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=async f=>readFile(new URL('../'+f,import.meta.url),'utf8');

test('le calendrier visible utilise uniquement le widget TradingView',async()=>{
 const s=await read('news.js');assert.match(s,/embed-widget-events\.js/);assert.match(s,/importanceFilter:'-1,0,1'/);assert.match(s,/locale:'fr'/);assert.doesNotMatch(s,/fetch\(['"]\/api\/economic-calendar/);
});

test('le démarrage authentifié dispose d’un repli si l’événement initial est manqué',async()=>{
  const s=await read('app.js');
  assert.match(s,/initAuth\(\)\.then\(\(\)=>\{if\(window\.__aureviaAuthenticated&&\['trial','licensed'\]\.includes\(window\.__aureviaLicense\?\.status\)\)bootAuthenticatedApp\(\);\}\)/);
  assert.match(s,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
