import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {selectCorrespondingCandles} from '../netlify/functions/ai-collaboration.mjs';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');

test('le client demande jusqu’à 500 bougies dans chacune des quatre unités',async()=>{
 const source=await read('analysis.js');
 for(const [tf,interval] of [['H4','4h'],['H1','1h'],['M30','30min'],['M15','15min']]){
  assert.match(source,new RegExp(tf+":\\{interval:'"+interval+"',count:500\\}"));
 }
 assert.doesNotMatch(source,/const COMMON_M15_WINDOW=500/);
 assert.doesNotMatch(source,/data\.candles\.length!==500/);
 assert.match(source,/outputsize<250/);
 assert.match(source,/selected\.length<250/);
});

test('le serveur accepte 250 à 500 bougies pour H4, H1, M30 et M15',async()=>{
 const source=await read('netlify/functions/ai-analysis.mjs');
 assert.ok(source.includes('limits={H4:500,H1:500,M30:500,M15:500}'));
 assert.match(source,/candles\.length<250/);
 assert.match(source,/decisionTimeframe:'M15'/);
 assert.match(source,/candleHistoryTarget:MAX_M15_WINDOW/);
});

test('H1 utilise exactement les 125 bougies H4 couvrant sa fenêtre de 500 heures',()=>{
 const start=Date.parse('2026-12-01T00:00:00Z');
 const h4=Array.from({length:500},(_,i)=>({t:new Date(start+i*4*3600000).toISOString()}));
 const h1=Array.from({length:500},(_,i)=>({t:new Date(start+i*3600000).toISOString()}));
 const selected=selectCorrespondingCandles(h4,h1);
 assert.equal(selected.length,125);
 assert.equal(selected[0].t,h1[0].t);
 assert.equal(selected.at(-1).t,h1.at(-1).t);
});

test('M30 utilise 250 bougies H1 et M15 utilise 250 bougies M30 sur la période correspondante',()=>{
 const start=Date.parse('2026-12-01T00:00:00Z');
 const h1=Array.from({length:500},(_,i)=>({t:new Date(start+i*3600000).toISOString()}));
 const m30=Array.from({length:500},(_,i)=>({t:new Date(start+i*30*60000).toISOString()}));
 const m30Parent=selectCorrespondingCandles(h1,m30);
 assert.equal(m30Parent.length,250);
 const m30History=Array.from({length:500},(_,i)=>({t:new Date(start+i*30*60000).toISOString()}));
 const m15=Array.from({length:500},(_,i)=>({t:new Date(start+i*15*60000).toISOString()}));
 const m15Parent=selectCorrespondingCandles(m30History,m15);
 assert.equal(m15Parent.length,250);
});

test('la fenêtre supérieure est filtrée par timestamps et non par un simple nombre fixe de bougies',()=>{
 const parent=[{t:'2026-12-01T00:00:00Z'},{t:'2026-12-01T04:00:00Z'},{t:'2026-12-01T08:00:00Z'},{t:'2026-12-01T12:00:00Z'}];
 const child=[{t:'2026-12-01T04:00:00Z'},{t:'2026-12-01T05:00:00Z'},{t:'2026-12-01T06:00:00Z'}];
 assert.deepEqual(selectCorrespondingCandles(parent,child),parent.slice(1,2));
});

test('la chaîne séquentielle transmet la fenêtre correspondante de l’unité supérieure',async()=>{
 const source=await read('netlify/functions/ai-collaboration.mjs');
 assert.match(source,/higherTimeframeReference/);
 assert.match(source,/selectCorrespondingCandles/);
 assert.ok(source.includes("const parentOf={H1:'H4',M30:'H1',M15:'M30'}"));
 assert.match(source,/candles\.length<250/);
 assert.match(source,/candles\.length>CANDLE_HISTORY_SIZE/);
 assert.ok(source.includes("const order=[['H4','cloudflare'],['H1','groq'],['M30','openrouter'],['M15','cloudflare']]"));
});
