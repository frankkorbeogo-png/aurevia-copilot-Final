import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
test('le client charge 42 H4, 168 H1, 336 M30 et jusqu’à 500 M15 sans minimum arbitraire de 250',async()=>{
 const source=await read('analysis.js');
 assert.match(source,/H4:\{interval:'4h',count:42\}/);assert.match(source,/H1:\{interval:'1h',count:168\}/);
 assert.match(source,/M30:\{interval:'30min',count:336\}/);assert.match(source,/M15:\{interval:'15min',count:500\}/);
 assert.match(source,/const COMMON_M15_WINDOW=500/);assert.match(source,/const m15=frames\.M15\.candles/);
 assert.doesNotMatch(source,/m15\.length<250/);
});
test('le serveur accepte au moins 30 bougies par unité, plafonne M15 à 500 et décide sur M15',async()=>{
 const source=await read('netlify/functions/ai-analysis.mjs');
 assert.match(source,/limits=\{H4:42,H1:168,M30:336,M15:500\}/);assert.match(source,/decisionTimeframe:'M15'/);
 assert.doesNotMatch(source,/frames\.M15\.candles\.length<250/);assert.doesNotMatch(source,/M15_HISTORY_BELOW_MINIMUM/);
 assert.match(source,/candleHistoryTarget:COMMON_M15_WINDOW/);assert.match(source,/candleHistoryComplete:m15\.length===COMMON_M15_WINDOW/);assert.match(source,/COMMON_M15_WINDOW=500/);
});
test('Groq reçoit le contexte M30 complet de 336 bougies, et non un ancien historique M15 de 250 bougies',async()=>{
 const source=await read('netlify/functions/ai-collaboration.mjs');
 assert.match(source,/timeframe:"M30"/);assert.match(source,/decisionTimeframe:'M30'/);assert.match(source,/336 chronological M30 OHLC candles/);
 assert.match(source,/candleCount:f\.candles\.length/);assert.match(source,/candles:compactCandleHistory\(f\.candles/);
 assert.doesNotMatch(source,/tf==='M15'\?250:30/);assert.doesNotMatch(source,/M15_HISTORY_BELOW_MINIMUM/);
 assert.match(source,/COLLABORATION_BUDGET_MS=42000/);
 assert.match(source,/STAGE_TIMEOUTS=\{cloudflare:9000,zai:7500,groq:4500,openrouter:6500\}/);\n assert.match(source,/SYNTHESIS_TIMEOUT_MS=10500/);
 assert.match(source,/const order=\[\['H4','cloudflare'\],\['H1','zai'\],\['M30','groq'\],\['M15','openrouter'\]\]/);
 assert.match(source,/finalReport=await ask\(gemini/);
 assert.match(source,/SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_GEMINI_SYNTHESIS/);
 assert.match(source,/timedOut&&attempt===0/);
 assert.match(source,/retry-after/);
 assert.doesNotMatch(source,/Math\.min\(4200/);
 assert.match(source,/laterAnalystBudget=order\.slice\(stageIndex\+1\)/);\n assert.match(source,/reservedForLater=laterAnalystBudget\+SYNTHESIS_TIMEOUT_MS\+700/);
});
