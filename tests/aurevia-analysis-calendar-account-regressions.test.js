import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');

test('le calendrier économique utilise exclusivement le widget TradingView', async () => {
  const news = await read('news.js');
  assert.match(news, /embed-widget-events\.js/);
  assert.match(news, /Calendrier mondial fourni exclusivement par TradingView/);
  assert.match(news, /script\.onerror\s*=/);
  assert.match(news, /timer=setTimeout\(\(\)=>\{[\s\S]*?inner\.querySelector\('iframe'\)/);
  assert.match(news, /retry\.addEventListener\('click',load\)/);
  assert.match(news, /return\s*\(\)=>\{\s*disposed=true/);
  assert.doesNotMatch(news, /ShowMyTrades|economic-calendar-api|alternativeCalendarProvider/i);
});

test('le cycle de vie du calendrier est attaché à la page Actualités et nettoyé à la sortie', async () => {
  const app = await read('app.js');
  assert.match(app, /let economicCalendarCleanup=null/);
  assert.match(app, /if\(economicCalendarCleanup&&page!=='actualites'\)\{economicCalendarCleanup\(\);economicCalendarCleanup=null;\}/);
  assert.match(app, /if\(page==='actualites'&&!economicCalendarCleanup\)\{economicCalendarCleanup=initEconomicCalendar\(\$\('calendarStandalone'\)\);\}/);
});

test('le DXY est épinglé sur TVC:DXY sans possibilité de changer le symbole', async () => {
  const app = await read('app.js');
  assert.match(app, /Graphique Dollar Index DXY — TradingView/);
  assert.match(app, /symbol=TVC%3ADXY/);
  assert.match(app, /symboledit=0/);
  assert.doesNotMatch(app, /symbol=AAPL/);
});

test('le détail de l’analyse IA et les diagnostics individuels des fournisseurs sont transmis au panneau',async()=>{
 const app=await read('app.js'),analysis=await read('analysis.js'),endpoint=await read('netlify/functions/ai-analysis.mjs');
 assert.match(analysis,/marketReading:aiResult\?\.marketReading\|\|''/);assert.match(analysis,/decisionDetails:decision/);assert.match(analysis,/formatProviderDiagnostics/);
 assert.match(app,/LECTURE DÉTAILLÉE DU MARCHÉ/);assert.match(app,/formatProviderDiagnostics\(state\.providerDiagnostics\)/);assert.match(app,/DONNÉES MANQUANTES/);
 assert.match(endpoint,/providerDiagnostics/);assert.match(endpoint,/marketReading:String\(out\.marketReading\|\|''\)\.slice\(0,10000\)/);
});
test('la suppression définitive est liée avant la restauration asynchrone de session et vérifiée côté serveur', async () => {
  const auth = await read('auth.js');
  const endpoint = await read('netlify/functions/account-delete.mjs');
  const init = auth.slice(auth.indexOf('export async function initAuth()'));
  const handlerAt = init.indexOf("deleteAccountButton.addEventListener('click'");
  const googleAt = init.indexOf('const startGoogleAuth=');
  assert.ok(handlerAt >= 0 && googleAt > handlerAt, 'le gestionnaire doit être attaché tôt dans initAuth');
  assert.match(init, /deleteAccountBound!=='1'/);
  assert.match(init, /sessionReady/);
  assert.match(init, /fetch\('\/api\/account-delete'/);
  assert.match(init, /confirmation:'SUPPRIMER'/);
  assert.match(endpoint, /body\.confirmation!=='SUPPRIMER'/);
  assert.match(endpoint, /aurevia_account_delete_guarded/);
  assert.match(endpoint, /LAST_ADMIN_PROTECTED/);
  assert.match(endpoint, /deleted:true/);
});


test('les quatre historiques sont transmis au moteur avec une limite M15 de 500 bougies',async()=>{
 const analysis=await read('analysis.js'),endpoint=await read('netlify/functions/ai-analysis.mjs'),collaboration=await read('netlify/functions/ai-collaboration.mjs');
 assert.match(analysis,/M15:\{interval:'15min',count:500\}/);assert.match(analysis,/requestAureviaAnalysis\(symbol,aiFrames/);assert.match(analysis,/const primary=analyses\.M15/);
 assert.match(endpoint,/limits=\{H4:42,H1:168,M30:336,M15:500\}/);assert.match(endpoint,/decisionTimeframe:'M15'/);assert.match(endpoint,/candleHistoryTarget:COMMON_M15_WINDOW/);
 assert.match(collaboration,/timeframe:"M30"/);assert.match(collaboration,/336 chronological M30 OHLC candles/);
});
test('H4, H1, M30 et M15 alimentent la synthèse ; M5 reste séparé après mitigation',async()=>{
 const endpoint=await read('netlify/functions/ai-analysis.mjs'),collaboration=await read('netlify/functions/ai-collaboration.mjs'),index=await read('index.html');
 assert.match(endpoint,/Les quatre rapports sont obligatoires/);assert.match(endpoint,/M5 reste une confirmation d’entrée distincte après mitigation/);
 assert.match(collaboration,/runAureviaM5Confirmation/);assert.match(index,/M15 · Analyse/);assert.match(index,/M30 · Contexte/);
 assert.match(index,/après mitigation de la zone M15, Groq propose le prix d’entrée, OpenRouter le conteste et Cloudflare contrôle le risque/);
});
