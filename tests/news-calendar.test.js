import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../news.js',import.meta.url),'utf8');
const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
test('calendar uses TradingView only, with an error state and visible retry',()=>{
 assert.match(source,/embed-widget-events\.js/);assert.match(source,/script\.onerror/);assert.doesNotMatch(source,/\/api\/economic-calendar/);
 assert.match(source,/Ouvrir le calendrier TradingView/);assert.match(source,/retry\.addEventListener\('click',load\)/);assert.match(app,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
test('calendar copy is safe and no HTML fallback table is rendered',()=>{
 assert.match(source,/textContent=String\(text\)/);assert.doesNotMatch(source,/renderCalendarTable/);assert.match(html,/id="calendarStandalone"/);
});
