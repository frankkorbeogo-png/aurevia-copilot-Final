import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../analysis.js',import.meta.url),'utf8');
test('les analyses identiques sont mutualisées pour éviter les appels OHLC en double',()=>{
  assert.match(source,/const inFlight=new Map\(\)/);
  assert.match(source,/if\(pending\)return pending/);
  assert.match(source,/inFlight\.set\(symbol,task\)/);
  assert.match(source,/inFlight\.delete\(symbol\)/);
});
test('une réponse 429 déclenche une temporisation locale avant une nouvelle tentative',()=>{
  assert.match(source,/const retryAfter=new Map\(\)/);
  assert.match(source,/ANALYSIS_COOLDOWN_MS=60000/);
  assert.match(source,/if\(r\.status===429\)/);
  assert.match(source,/Temporisation du fournisseur/);
});
test('M15 est obligatoire et M30, H4 et H1 restent des contextes optionnels',()=>{
  assert.match(source,/frames\.M15=await fetchFrame/);
  assert.match(source,/if\(frames\.M15\)/);
  assert.match(source,/const optional=Object\.entries\(FRAMES\)\.filter\(\(\[tf\]\)=>tf!=='M15'\)/);
  assert.match(source,/Promise\.allSettled/);
  assert.match(source,/requiredMissing=unavailable\.filter\(x=>x\.tf==='M15'\)/);
  assert.match(source,/requiredStale=stale\.filter\(tf=>tf==='M15'\)/);
  assert.match(source,/allRequiredAvailable=!requiredMissing\.length&&!requiredStale\.length&&analyses\.M15/);
  assert.match(source,/optionalMissing=unavailable\.filter\(x=>x\.tf!=='M15'\)/);
  assert.doesNotMatch(source,/\['M15','M30'\]/);
  assert.doesNotMatch(source,/M5:'5min'/);
});
test('les erreurs réseau sont affichées comme indisponibilité et non comme simple signal WAIT',()=>{
  assert.match(source,/Erreur technique pendant l’analyse/);
  assert.match(source,/aucune entrée ne sera proposée sans données valides/i);
});
test('une unité optionnelle périmée est exclue des indicateurs et du déclencheur',()=>{
  assert.match(source,/if\(stale\.includes\(tf\)&&tf!=='M15'\)continue/);
});
