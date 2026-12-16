import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=async f=>readFile(new URL('../'+f,import.meta.url),'utf8');

test('le calendrier visible utilise exclusivement TradingView sans source de repli',async()=>{
  const s=await read('news.js');
  assert.match(s,/embed-widget-events\.js/);
  assert.match(s,/Calendrier mondial fourni exclusivement par TradingView/);
  assert.doesNotMatch(s,/\/api\/economic-calendar|renderCalendarTable|api\/public\/calendar/);
});

test('le démarrage authentifié dispose d’un repli si l’événement initial est manqué',async()=>{
  const s=await read('app.js');
  assert.match(s,/initAuth\(\)\.then\(\(\)=>\{if\(window\.__aureviaAuthenticated&&\['trial','licensed'\]\.includes\(window\.__aureviaLicense\?\.status\)\)bootAuthenticatedApp\(\);\}\)/);
  assert.match(s,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
