import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=async f=>readFile(new URL('../'+f,import.meta.url),'utf8');

test('le calendrier visible utilise uniquement le widget TradingView',async()=>{
 const news=await read('news.js'),config=await read('netlify.toml');
 assert.match(news,/embed-widget-events\.js/);assert.match(news,/tradingview\.com\/economic-calendar/);
 assert.doesNotMatch(news,/\/api\/economic-calendar/);assert.doesNotMatch(config,/\/api\/economic-calendar/);
});
test('le démarrage authentifié conserve son repli si l’événement initial est manqué',async()=>{
 const app=await read('app.js');
 assert.match(app,/initAuth\(\)\.then\(\(\)=>\{if\(window\.__aureviaAuthenticated&&\['trial','licensed'\]\.includes\(window\.__aureviaLicense\?\.status\)\)bootAuthenticatedApp\(\);\}\)/);
 assert.match(app,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
