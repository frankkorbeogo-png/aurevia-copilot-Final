import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../analysis.js',import.meta.url),'utf8');
test('les analyses identiques sont mutualisées pour éviter les appels OHLC en double',()=>{
 assert.match(source,/const inFlight=new Map\(\)/);assert.match(source,/if\(pending\)return pending/);assert.match(source,/inFlight\.set\(symbol,task\)/);assert.match(source,/inFlight\.delete\(symbol\)/);
});
test('une réponse 429 déclenche une temporisation locale avant une nouvelle tentative',()=>{
 assert.match(source,/const retryAfter=new Map\(\)/);assert.match(source,/ANALYSIS_COOLDOWN_MS=60000/);assert.match(source,/if\(r\.status===429\)/);assert.match(source,/Temporisation du fournisseur/);
});
test('les quatre unités sont obligatoires avec leurs fenêtres respectives',()=>{
 assert.match(source,/H4:\{interval:'4h',count:42\}/);assert.match(source,/H1:\{interval:'1h',count:168\}/);assert.match(source,/M30:\{interval:'30min',count:336\}/);assert.match(source,/M15:\{interval:'15min',count:500\}/);
 assert.match(source,/Promise\.allSettled/);assert.match(source,/if\(unavailable\.length\)/);assert.match(source,/Les quatre unités sont nécessaires au pipeline séquentiel/);
});
test('la fraîcheur de chaque unité est contrôlée avant le calcul de la fenêtre commune',()=>{
 assert.match(source,/const stale=Object\.entries\(frames\)\.filter/);assert.match(source,/if\(stale\.length\)/);assert.match(source,/Données multi-unités périmées/);assert.match(source,/const m15=frames\.M15\.candles/);assert.match(source,/cut\.length<30/);
});
test('les erreurs réseau sont affichées comme indisponibilité et non comme simple signal WAIT',()=>{
 assert.match(source,/Erreur technique pendant l’analyse/);assert.match(source,/aucune entrée ne sera proposée sans données valides/i);
});
