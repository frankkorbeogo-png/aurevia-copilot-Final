import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('diagnostic IA affiche la répartition séquentielle actuelle', async () => {
  const admin = await readFile(new URL('../netlify/functions/admin-api.mjs', import.meta.url), 'utf8');
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const collaboration = await readFile(new URL('../netlify/functions/ai-collaboration.mjs', import.meta.url), 'utf8');
  const app = await readFile(new URL('../app.js', import.meta.url), 'utf8');
  const analysis = await readFile(new URL('../netlify/functions/ai-analysis.mjs', import.meta.url), 'utf8');

  const expected = "const expected=[['cloudflare','Cloudflare · H4'],['zai','Z.AI · H1'],['groq','Groq · M30'],['openrouter','OpenRouter · M15'],['gemini','Gemini · synthèse finale']];";
  assert.ok(admin.includes(expected), 'le panneau admin doit afficher Cloudflare H4 puis Gemini en synthèse finale');
  assert.match(html, /H4 — Cloudflare/);
  assert.match(html, /Synthèse finale — Gemini/);
  assert.match(collaboration, /const order=\[\['H4','cloudflare'\],\['H1','zai'\],\['M30','groq'\],\['M15','openrouter'\]\]/);
  assert.match(collaboration, /finalReport=await ask\(gemini,/);
  assert.doesNotMatch(collaboration, /missingData:\['Synthèse Cloudflare'\]/);
  assert.match(app, /Gemini rend la décision finale/);
  assert.doesNotMatch(app, /Cloudflare rend(?:ra)? la décision finale/);
  assert.match(analysis, /pipeline séquentiel multi-unités H4 → H1 → M30 → M15, puis synthèse finale Gemini/);
  assert.match(analysis, /La synthèse finale Gemini décide BUY\/SELL\/WAIT/);
  assert.match(analysis, /provider:'AUREVIA · Gemini synthèse finale'/);
  assert.doesNotMatch(analysis, /synthèse finale Cloudflare|synthèse finale\. Cloudflare/i);
  assert.match(collaboration, /COLLABORATION_BUDGET_MS=46000/);
  assert.match(collaboration, /zai:10500/);
  assert.match(collaboration, /openrouter:9000/);
  assert.ok(admin.includes("id==='zai'?8500:id==='openrouter'?9500:6500"));
  assert.match(admin, /Quota ou limite Gemini atteint/);
  assert.match(collaboration, /SYNTHESIS_TIMEOUT_MS=10500/);
  assert.match(collaboration, /laterAnalystBudget=order\.slice\(stageIndex\+1\)/);
});
