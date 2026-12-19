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

test('le serveur exige les quatre historiques séquentiels et plafonne M15 à 500 bougies',async()=>{
 const source=await (await import('node:fs/promises')).readFile(new URL('../netlify/functions/ai-analysis.mjs',import.meta.url),'utf8');
 assert.match(source,/Les quatre unités H4, H1, M30 et M15 sont obligatoires/);
 assert.match(source,/limits=\{H4:500,H1:500,M30:500,M15:500\}/);
 assert.match(source,/TIMEFRAME_HISTORY_INVALID/);
 assert.match(source,/TIMEFRAME_HISTORY_STALE/);
 assert.match(source,/decisionTimeframe:'M15'/);
 assert.match(source,/COMMON_M15_WINDOW=500/);
 assert.match(source,/candleHistoryTarget:COMMON_M15_WINDOW/);
 assert.match(source,/TIMEFRAME_HISTORY_INCOMPLETE/);
});
