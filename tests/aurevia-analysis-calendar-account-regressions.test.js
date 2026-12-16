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

test('le détail de l’analyse IA est transmis au panneau et distingue les contrôles des IA', async () => {
  const app = await read('app.js');
  const analysis = await read('analysis.js');
  const endpoint = await read('netlify/functions/ai-analysis.mjs');
  assert.match(analysis, /marketReading:aiResult\?\.marketReading\|\|''/);
  assert.match(analysis, /decisionDetails:decision/);
  assert.match(app, /LECTURE DÉTAILLÉE DU MARCHÉ/);
  assert.match(app, /CONTRÔLE DES IA/);
  assert.match(app, /POINTS CONFIRMÉS/);
  assert.match(app, /DIVERGENCES/);
  assert.match(app, /BLOCAGES CRITIQUES/);
  assert.match(app, /DONNÉES MANQUANTES/);
  assert.match(endpoint, /marketReading:String\(out\.marketReading\|\|''\)\.slice\(0,10000\)/);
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


test('M15 est l’unité principale et transmet exactement 250 bougies clôturées au moteur IA', async () => {
  const analysis = await read('analysis.js');
  const endpoint = await read('netlify/functions/ai-analysis.mjs');
  const collaboration = await read('netlify/functions/ai-collaboration.mjs');
  assert.match(analysis, /frames\.M15=await fetchFrame\(pair,FRAMES\.M15,251\)/);
  assert.match(analysis, /requestAureviaAnalysis\(symbol,\{candles:frames\.M15\.candles/);
  assert.match(analysis, /m15\.candles\.slice\(-250\)/);
  assert.match(analysis, /const primary=analyses\.M15/);
  assert.match(endpoint, /m15\.candles\.length!==250/);
  assert.match(endpoint, /decisionTimeframe:'M15'/);
  assert.match(endpoint, /candleCountM15:candles\.length/);
  assert.match(endpoint, /250 bougies OHLC M15 clôturées/);
  assert.match(collaboration, /inputCandleCountM15:candleCountM15/);
  assert.match(collaboration, /candleCountM15=Array\.isArray\(market\.candles\)/);
});

test('M30, H1 et H4 restent des contextes facultatifs et M5 confirme l’entrée après mitigation M15', async () => {
  const endpoint = await read('netlify/functions/ai-analysis.mjs');
  const collaboration = await read('netlify/functions/ai-collaboration.mjs');
  const index = await read('index.html');
  assert.match(endpoint, /M15 est l’unité principale de décision/);
  assert.match(endpoint, /M30, H4 et H1 peuvent être indisponibles/);
  assert.match(collaboration, /250 bougies M15/);
  assert.match(index, /M15 · Analyse/);
  assert.match(index, /M30 · Contexte/);
  assert.match(index, /validation automatique par l’IA sur M5/);
});
