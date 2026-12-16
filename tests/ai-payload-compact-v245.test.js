import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=async p=>readFile(new URL('../'+p,import.meta.url),'utf8');
test('le moteur exige les quatre historiques et conserve jusqu’à 500 bougies M15',async()=>{
 const source=await read('netlify/functions/ai-analysis.mjs');
 assert.match(source,/limits=\\{H4:42,H1:168,M30:336,M15:500\\}/);
 assert.match(source,/COMMON_M15_WINDOW=500/);
 assert.match(source,/candleHistoryTarget:COMMON_M15_WINDOW/);
 assert.match(source,/candleHistoryComplete:m15\\.length===COMMON_M15_WINDOW/);
 assert.match(source,/COMMON_WINDOW_MISMATCH/);
 assert.match(source,/const m15=packed\\.M15\\.candles/);
});
test('les contextes secondaires sont compactés et la sortie est plafonnée',async()=>{
 const source=await read('netlify/functions/ai-analysis.mjs');
 assert.match(source,/function compactAIContext/);
 assert.match(source,/compactAIContext\\(f\\.indicators/);
 assert.match(source,/compactMacroContext\\(context\\.macro/);
 const collaboration=await read('netlify/functions/ai-collaboration.mjs');
 assert.match(collaboration,/body\\.max_tokens=aggressive\\?1200:1600/);
});
test('le client charge les fenêtres définies pour les quatre analystes',async()=>{
 const client=await read('analysis.js');
 assert.match(client,/H4:\\{interval:'4h',count:42\\}/);
 assert.match(client,/H1:\\{interval:'1h',count:168\\}/);
 assert.match(client,/M30:\\{interval:'30min',count:336\\}/);
 assert.match(client,/M15:\\{interval:'15min',count:500\\}/);
 assert.match(client,/COMMON_M15_WINDOW=500/);
 assert.match(client,/slice\\(-COMMON_M15_WINDOW\\)/);
 assert.match(client,/requestAureviaAnalysis\\(symbol,aiFrames/);
 assert.match(client,/async function fetchFrame\\(symbol,interval,outputsize\\)/);
 assert.match(client,/outputsize<30\\|\\|outputsize>500/);
});
