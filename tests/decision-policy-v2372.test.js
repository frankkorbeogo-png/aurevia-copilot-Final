import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanScenario} from '../netlify/functions/ai-analysis.mjs';

test('V2.3.72 accepte une directive M15 exploitable sans estimation de probabilité',()=>{
 const scenario={direction:'BUY',entryZone:{low:1998,high:2002},entry:2000,stopLoss:1990,takeProfits:[2010,2020],confirmationScore:62,scoreComponents:[{label:'Structure',passed:true,weight:20},{label:'EMA',passed:true,weight:20},{label:'RSI',passed:true,weight:22},{label:'MACD',passed:false,weight:18},{label:'Liquidité',passed:false,weight:20}],reason:'Structure M15 haussière et momentum en reprise.',orderType:'BUY LIMIT',limitPrice:2000};
 const result=cleanScenario(scenario,'BUY',2001);
 assert.ok(result);
 assert.equal(result.probability,null);
 assert.equal(result.probabilityStatus,'NON_FOURNIE');
});

test('V2.3.72 rejette toujours les niveaux incohérents même si la probabilité est facultative',()=>{
 const scenario={direction:'BUY',entryZone:{low:1998,high:2002},entry:2000,stopLoss:2005,takeProfits:[2010],confirmationScore:62};
 assert.equal(cleanScenario(scenario,'BUY',2001),null);
});

test('le contexte macro est transmis comme contexte et ne remplace pas les quatre historiques techniques',async()=>{const s=await (await import('node:fs/promises')).readFile(new URL('../netlify/functions/ai-analysis.mjs',import.meta.url),'utf8');assert.match(s,/compactMacroContext\(context\.macro/);assert.match(s,/context:\{macro:compactMacroContext/);assert.match(s,/Les quatre rapports sont obligatoires/);assert.match(s,/M15 est l’unité de décision finale/);});
test('le contexte macro est demandé pour tous les instruments pris en charge',async()=>{const s=await (await import('node:fs/promises')).readFile(new URL('../analysis.js',import.meta.url),'utf8');assert.match(s,/fetchMacroContext\(symbol\)/);assert.doesNotMatch(s,/symbol==='XAUUSD'\?await fetchMacroContext/);});
