import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../netlify/functions/ai-analysis.mjs', import.meta.url), 'utf8');

test('le moteur IA exige et conserve les 250 bougies M15 clôturées', () => {
  assert.match(source, /m15\.candles\.length!==250/);
  assert.match(source, /const candles=m15\.candles\.map\(c=>/);
  assert.doesNotMatch(source, /m15\.candles\.slice\(-40\)/);
  assert.match(source, /candleHistoryTarget:250/);
});

test('les contextes secondaires sont compactés et la sortie est plafonnée', async () => {
  assert.match(source, /function compactAIContext/);
  assert.match(source, /compactAIContext\(m15\.indicators/);
  assert.ok(source.includes('compactMacroContext(context.macro'));
  const collaboration = await readFile(new URL('../netlify/functions/ai-collaboration.mjs', import.meta.url), 'utf8');
  assert.match(collaboration, /body\.max_tokens=aggressive\?1200:1600/);
  assert.match(collaboration, /body\.max_tokens=aggressive\?2400:1800/);
  assert.match(collaboration, /compactRoleMessages\(messages,p\.id,aggressive\)/);
});

test('le client charge 251 bougies pour conserver 250 clôturées et transmet exactement 250 au serveur', async () => {
  const client = await readFile(new URL('../analysis.js', import.meta.url), 'utf8');
  assert.match(client, /fetchFrame\(pair,FRAMES\.M15,251\)/);
  assert.match(client, /m15\.candles\.slice\(-250\)/);
});
