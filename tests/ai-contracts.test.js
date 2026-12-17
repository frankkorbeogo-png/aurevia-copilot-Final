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
