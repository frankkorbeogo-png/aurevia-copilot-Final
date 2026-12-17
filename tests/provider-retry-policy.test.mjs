import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

const source=await readFile(new URL('../netlify/functions/ai-collaboration.mjs',import.meta.url),'utf8');

test('OpenRouter dispose d’une seconde tentative bornée après timeout transitoire',()=>{
 assert.match(source,/isOpenRouter\s*=\s*p\.id===['"]openrouter['"]/);
 assert.match(source,/\(isGemini\|\|isOpenRouter\)&&timedOut&&attempt===0/);
 assert.match(source,/retryableOpenRouter/);
});

test('Gemini ne retente pas aveuglément les quotas et erreurs de facturation',()=>{
 assert.match(source,/geminiHardQuota/);
 assert.match(source,/r\.status===429&&!geminiHardQuota/);
});

test('Les réponses OpenRouter indiquant un quota ou un crédit épuisé ne sont pas retentées',()=>{
 assert.match(source,/openRouterHardQuota/);
 assert.match(source,/r\.status===429&&!openRouterHardQuota/);
});
