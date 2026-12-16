import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../news.js',import.meta.url),'utf8');
const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
test('calendar uses TradingView exclusively with a visible retry',()=>{
 assert.match(source,/embed-widget-events\.js/);assert.match(source,/script\.onerror/);assert.doesNotMatch(source,/\/api\/economic-calendar|renderCalendarTable/);
 assert.match(source,/Ouvrir le calendrier TradingView/);assert.match(app,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
test('calendar mounts a dedicated TradingView widget and provides cleanup',()=>{
 assert.match(source,/tradingview-widget-container__widget/);assert.match(source,/return \(\)=>\{/);assert.match(html,/id="calendarStandalone"/);
});
