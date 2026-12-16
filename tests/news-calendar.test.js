import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../news.js',import.meta.url),'utf8');
const app=await readFile(new URL('../app.js',import.meta.url),'utf8');
const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
test('calendar uses TradingView as the only visible source and offers a retry',()=>{
 assert.match(source,/embed-widget-events\.js/);assert.match(source,/script\.onerror/);assert.doesNotMatch(source,/\/api\/economic-calendar/);assert.doesNotMatch(source,/renderCalendarTable/);assert.match(source,/Ouvrir le calendrier TradingView/);assert.match(app,/initEconomicCalendar\(\$\('calendarStandalone'\)\)/);
});
test('calendar container is mounted on the news page',()=>{assert.match(html,/id="calendarStandalone"/);});
