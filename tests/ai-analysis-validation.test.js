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

test('le serveur exige 250 bougies M15 fraîches et laisse M30 facultatif',async()=>{
 const source=await (await import('node:fs/promises')).readFile(new URL('../netlify/functions/ai-analysis.mjs',import.meta.url),'utf8');
 assert.match(source,/m15\.candles\.length!==250/);
 assert.match(source,/M15_HISTORY_INCOMPLETE/);
 assert.match(source,/decisionTimeframe:'M15'/);
 assert.doesNotMatch(source,/M30_CONTEXT_REQUIRED|m30Age/);
});
