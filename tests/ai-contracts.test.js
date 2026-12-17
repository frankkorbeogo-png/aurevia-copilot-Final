import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAnalystReport, analystRolePrompt, arbitrationPrompt } from '../netlify/functions/ai-contracts.mjs';

test('validateAnalystReport normalizes a valid analyst report', () => {
  const report = validateAnalystReport({
    decision: 'buy',
    summary: 'Structure haussière observée.',
    scenarios: { buy: { direction: 'BUY' }, sell: null },
    confidenceScore: 84
  }, 'H4');
  assert.equal(report.timeframe, 'H4');
  assert.equal(report.decision, 'BUY');
  assert.equal(report.confidenceScore, 84);
  assert.equal(report.reportValidation.valid, true);
});

test('validateAnalystReport rejects a mismatched timeframe', () => {
  assert.throws(() => validateAnalystReport({
    timeframe: 'M30', decision: 'WAIT', summary: 'Rapport'
  }, 'H1'), { code: 'ANALYST_TIMEFRAME_MISMATCH' });
});

test('validateAnalystReport rejects a missing summary', () => {
  assert.throws(() => validateAnalystReport({
    decision: 'WAIT'
  }, 'M15'), { code: 'ANALYST_REPORT_INCOMPLETE' });
});

test('analyst roles remain specialized by timeframe', () => {
  assert.match(analystRolePrompt('H4'), /CLOUDFLARE/);
  assert.match(analystRolePrompt('H1'), /Z\.AI/);
  assert.match(analystRolePrompt('M30'), /LIQUIDITÉ M30/);
  assert.match(analystRolePrompt('M15'), /CONTRE-ANALYSTE/);
  assert.match(arbitrationPrompt(), /GEMINI — ARBITRE FINAL INDÉPENDANT/);
});


import { validateFinalSynthesis } from '../netlify/functions/ai-contracts.mjs';

test('Gemini BUY is accepted only with coherent entry, stop, target and invalidation', () => {
  const result = validateFinalSynthesis({decision:'BUY',summary:'Confluence haussière',confidenceScore:82,buy:{
    direction:'BUY',entryZone:{low:100,high:102},entry:101,stopLoss:98,takeProfits:[105,108],invalidation:'Clôture M15 sous 98'
  }});
  assert.equal(result.decision,'BUY');
  assert.equal(result.finalValidation.valid,true);
});
test('Gemini directional synthesis is rejected when levels or invalidation are missing', () => {
  assert.throws(() => validateFinalSynthesis({decision:'SELL',summary:'Scénario vendeur',sell:{
    direction:'SELL',entryZone:{low:100,high:102},entry:101,stopLoss:103,takeProfits:[98]
  }}), {code:'FINAL_SCENARIO_INVALID'});
});
test('Gemini critical veto converts a directional decision to WAIT', () => {
  const result = validateFinalSynthesis({decision:'BUY',summary:'Scénario',veto:true,buy:{
    direction:'BUY',entryZone:{low:100,high:102},entry:101,stopLoss:98,takeProfits:[105],invalidation:'Sous 98'
  }});
  assert.equal(result.decision,'WAIT');
  assert.equal(result.finalValidation.vetoApplied,true);
});
test('Gemini critical veto is normalized to WAIT', () => {
  const result=validateFinalSynthesis({decision:'SELL',summary:'Risque critique',riskLevel:'CRITICAL'});
  assert.equal(result.decision,'WAIT');
  assert.equal(result.finalValidation.vetoApplied,true);
});
