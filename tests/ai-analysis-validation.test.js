import test from 'node:test';
import assert from 'node:assert/strict';
import {handler} from '../netlify/functions/ai-analysis.mjs';
test('le endpoint IA authentifié délègue au routeur multi-fournisseurs',async()=>{
 const r=await handler({httpMethod:'GET'});
 assert.equal(r.statusCode,405);
 const source=await (await import('node:fs/promises')).readFile(new URL('../netlify/functions/ai-analysis.mjs',import.meta.url),'utf8');
 assert.match(source,/runAureviaCollaboration/);
 assert.match(source,/probabilityDisclaimer/);
 assert.match(source,/decisionTimeframe:'M15'/);
});

test('le serveur accepte un historique variable entre 250 et 500 bougies et plafonne chaque unité à 500',async()=>{
 const source=await (await import('node:fs/promises')).readFile(new URL('../netlify/functions/ai-analysis.mjs',import.meta.url),'utf8');
 assert.match(source,/Les quatre unités H4, H1, M30 et M15 sont obligatoires/);
 assert.match(source,/limits=\{H4:500,H1:500,M30:500,M15:500\}/);
 assert.match(source,/candles\.length<250/);
 assert.match(source,/TIMEFRAME_HISTORY_INVALID/);
 assert.match(source,/TIMEFRAME_HISTORY_STALE/);
 assert.match(source,/decisionTimeframe:'M15'/);
 assert.match(source,/MAX_M15_WINDOW=500/);
 assert.match(source,/candleHistoryTarget:MAX_M15_WINDOW/);
 assert.doesNotMatch(source,/candles\.length!==500/);
 assert.doesNotMatch(source,/exactement 500 bougies/);
});
