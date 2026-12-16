import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const providerSource = await readFile(new URL('../netlify/functions/_ai-provider.mjs', import.meta.url), 'utf8');
const analysisSource = await readFile(new URL('../netlify/functions/ai-analysis.mjs', import.meta.url), 'utf8');
const clientSource = await readFile(new URL('../analysis.js', import.meta.url), 'utf8');

test('Gemini conserve le contexte complet et reçoit un plafond de sortie adapté', () => {
  assert.match(providerSource, /provider\.id === 'gemini' \? Math\.min\(max_tokens, 2200\)/);
  assert.match(providerSource, /provider\.id === 'groq' \? \(compact \? compactMessagesForGroq/);
});

test('Cloudflare reçoit un contexte compact multi-timeframe et une sortie plus courte', () => {
  assert.match(providerSource, /compactMessagesForCloudflare/);
  assert.match(providerSource, /provider\.id === 'cloudflare' \? Math\.min\(max_tokens, 1400\)/);
  assert.match(providerSource, /data\.context\.timeframes/);
});

test('Groq garde le contexte initial puis compacte seulement après HTTP 413', () => {
  assert.match(providerSource, /response\.status === 413 && !compactGroqRetry/);
  assert.match(providerSource, /compactMessagesForGroq\(messages\)/);
  assert.match(providerSource, /Math\.min\(max_tokens, 1800\)/);
});

test('l’analyse transmet H4, H1, M30 et M15 puis réserve la validation d’entrée à M5', () => {
  assert.match(clientSource, /H4:\{interval:'4h',count:42\}/);
  assert.match(clientSource, /H1:\{interval:'1h',count:168\}/);
  assert.match(clientSource, /M30:\{interval:'30min',count:336\}/);
  assert.match(clientSource, /M15:\{interval:'15min',count:500\}/);
  assert.match(clientSource, /requestAureviaAnalysis\(symbol,aiFrames/);
  assert.match(analysisSource, /M5 reste une confirmation d’entrée distincte après mitigation/);
  assert.match(analysisSource, /Les quatre rapports sont obligatoires/);
});
