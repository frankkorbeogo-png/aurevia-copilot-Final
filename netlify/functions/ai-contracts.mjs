const DIRECTIONS = new Set(['BUY','SELL','WAIT']);
const LIST_FIELDS = ['criticalBlockers','risks','agreements','disagreements','reasoning'];

export function validateAnalystReport(report, expectedTimeframe) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw Object.assign(new Error(expectedTimeframe + ' : rapport IA absent ou invalide.'), { code: 'INVALID_ANALYST_REPORT' });
  }
  const timeframe = String(report.timeframe || '').toUpperCase();
  if (!timeframe) {
    throw Object.assign(new Error(expectedTimeframe + ' : timeframe absent du rapport IA.'), { code: 'ANALYST_TIMEFRAME_MISSING' });
  }
  if (timeframe !== expectedTimeframe) {
    throw Object.assign(new Error(expectedTimeframe + ' : timeframe incohérent dans le rapport IA.'), { code: 'ANALYST_TIMEFRAME_MISMATCH' });
  }
  const decision = String(report.decision || '').toUpperCase();
  if (!DIRECTIONS.has(decision)) {
    throw Object.assign(new Error(expectedTimeframe + ' : décision IA non reconnue.'), { code: 'INVALID_ANALYST_DECISION' });
  }
  const summary = String(report.summary || '').trim();
  if (!summary) {
    throw Object.assign(new Error(expectedTimeframe + ' : résumé IA manquant.'), { code: 'ANALYST_REPORT_INCOMPLETE' });
  }
  const scenarios = report.scenarios && typeof report.scenarios === 'object' ? report.scenarios : {};
  if (expectedTimeframe === 'M15' && decision !== 'WAIT') {
    const scenario = scenarios[decision.toLowerCase()] ?? report[decision.toLowerCase()] ?? null;
    const zone = scenario?.entryZone || {};
    const low = Number(zone.low), high = Number(zone.high), entry = Number(scenario?.entry);
    const stop = Number(scenario?.stopLoss);
    const targets = Array.isArray(scenario?.takeProfits) ? scenario.takeProfits.map(Number) : [];
    const valid = String(scenario?.direction || '').toUpperCase() === decision &&
      [low, high, entry, stop].every(Number.isFinite) && low > 0 && high >= low &&
      entry >= low && entry <= high && targets.length > 0 && targets.every(Number.isFinite) &&
      (decision === 'BUY' ? stop < entry && targets.every(value => value > entry) : stop > entry && targets.every(value => value < entry)) &&
      String(scenario?.invalidation || '').trim().length > 0;
    if (!valid) throw Object.assign(new Error('M15 : scénario directionnel incomplet ou niveaux incohérents.'), { code: 'M15_SCENARIO_INVALID' });
  }
  const selectedScenario = ['BUY','SELL','WAIT'].includes(String(report.selectedScenario || '').toUpperCase())
    ? String(report.selectedScenario).toUpperCase()
    : decision;
  if (expectedTimeframe === 'M15' && selectedScenario !== decision) {
    throw Object.assign(new Error('M15 : scénario sélectionné différent de la décision annoncée.'), { code: 'M15_SCENARIO_DECISION_MISMATCH' });
  }
  const score = Number(report.confidenceScore);
  return {
    ...report,
    timeframe: expectedTimeframe,
    decision,
    summary: summary.slice(0, 5000),
    marketReading: String(report.marketReading || '').slice(0, 10000),
    scenarios: { buy: scenarios.buy ?? report.buy ?? null, sell: scenarios.sell ?? report.sell ?? null },
    selectedScenario,
    criticalBlockers: Array.isArray(report.criticalBlockers) ? report.criticalBlockers.slice(0, 12) : [],
    risks: Array.isArray(report.risks) ? report.risks.slice(0, 12) : [],
    agreements: Array.isArray(report.agreements) ? report.agreements.slice(0, 12) : [],
    disagreements: Array.isArray(report.disagreements) ? report.disagreements.slice(0, 12) : [],
    confidenceScore: Number.isFinite(score) ? Math.max(0, Math.min(100, Math.round(score))) : null,
    reportValidation: { valid: true, timeframeMatched: true, decisionRecognized: true, summaryPresent: true }
  };
}


export function validateFinalSynthesis(report) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw Object.assign(new Error('Synthèse Gemini absente ou invalide.'), { code: 'INVALID_FINAL_SYNTHESIS' });
  }
  const decision = String(report.decision || '').toUpperCase();
  const summary = String(report.summary || '').trim();
  if (!['BUY','SELL','WAIT'].includes(decision) || !summary) {
    throw Object.assign(new Error('Décision ou résumé Gemini manquant.'), { code: 'INVALID_FINAL_SYNTHESIS' });
  }
  const blockers = Array.isArray(report.criticalBlockers) ? report.criticalBlockers.filter(Boolean) : [];
  const risks = Array.isArray(report.risks) ? report.risks.filter(Boolean) : [];
  const veto = report.veto === true || String(report.riskLevel || '').toUpperCase() === 'CRITICAL' || blockers.length > 0;
  if ((decision === 'BUY' || decision === 'SELL') && !veto) {
    const scenario = report[decision.toLowerCase()];
    const zone = scenario?.entryZone || {};
    const low = Number(zone.low), high = Number(zone.high), entry = Number(scenario?.entry);
    const stop = Number(scenario?.stopLoss);
    const targets = Array.isArray(scenario?.takeProfits) ? scenario.takeProfits.map(Number) : [];
    const valid = String(scenario?.direction || '').toUpperCase() === decision &&
      [low,high,entry,stop].every(Number.isFinite) && low > 0 && high >= low &&
      entry >= low && entry <= high && targets.length > 0 && targets.every(Number.isFinite) &&
      (decision === 'BUY' ? stop < entry && targets.every(x => x > entry) : stop > entry && targets.every(x => x < entry)) &&
      String(scenario?.invalidation || '').trim().length > 0;
    if (!valid) throw Object.assign(new Error('Scénario Gemini incomplet : direction, zone, entrée, SL, TP ou invalidation incohérents.'), { code: 'FINAL_SCENARIO_INVALID' });
  }
  return { ...report, decision: veto ? 'WAIT' : decision, summary: summary.slice(0,5000),
    marketReading: String(report.marketReading || '').slice(0,10000),
    criticalBlockers: blockers.slice(0,12), risks: risks.slice(0,12),
    confidenceScore: Number.isFinite(Number(report.confidenceScore)) ? Math.max(0,Math.min(100,Math.round(Number(report.confidenceScore)))) : null,
    finalValidation: { valid: true, scenarioValidated: decision === 'WAIT' || !veto, vetoApplied: veto } };
}

export function analystRolePrompt(timeframe) {
  const roles = {
    H4: 'RÔLE CLOUDFLARE — ARCHITECTE DU CONTEXTE H4. Détermine le régime dominant, la tendance de fond, les zones majeures, les niveaux structurels et les scénarios directionnels. Distingue tendance, correction et range. N’invente aucune donnée macro ou supérieure absente. Tu poses le cadre ; tu ne donnes pas seul un signal d’entrée.',
    H1: 'RÔLE Z.AI / GLM — AUDITEUR DE STRUCTURE H1. Vérifie le cadre H4 sans le recopier. Confirme, nuance ou conteste sa direction avec des éléments H1 observables : BOS, CHoCH, séquences de sommets/creux, momentum et invalidations. Explique précisément tout désaccord avec H4.',
    M30: 'RÔLE GROQ — SPÉCIALISTE LIQUIDITÉ M30. Localise liquidité externe/interne, equal highs/lows, sweeps, displacement, FVG, order blocks et zones de réaction uniquement lorsqu’ils sont visibles dans les données fournies. Relie les zones au contexte H4/H1 et identifie où un scénario devient invalide.',
    M15: 'RÔLE OPENROUTER — CONTRE-ANALYSTE ET VALIDATEUR M15. Ne cherche pas à confirmer les autres par défaut. Teste les scénarios contre les bougies M15, cherche les preuves contraires, les pièges de liquidité, les entrées tardives et les invalidations. Propose une alternative si elle est mieux étayée. BUY/SELL uniquement si le scénario est défendable ; sinon WAIT.'
  };
  return roles[timeframe] || 'Analyste technique indépendant.';
}

export function arbitrationPrompt() {
  return 'RÔLE ARBITRE FINAL INDÉPENDANT D’AUREVIA (Gemini est le fournisseur principal ; un fournisseur de secours explicitement identifié peut assurer ce rôle si Gemini est indisponible). Lis et confronte les quatre rapports complets H4, H1, M30 et M15. Ne fais jamais de vote majoritaire. Évalue la qualité des preuves, la cohérence des niveaux, la hiérarchie des unités de temps et les invalidations. H4 définit le contexte, H1 audite la structure, M30 apporte la lecture de liquidité, M15 porte la validation du scénario. Un désaccord n’impose pas automatiquement WAIT : tranche selon les preuves et explique pourquoi. En revanche, oppose un veto et choisis WAIT si les données sont incohérentes, si un rapport obligatoire est invalide, si le scénario M15 est invalidé ou si un risque critique n’est pas résolu. N’invente aucun prix. Le score 0–100 mesure la confluence qualitative, jamais la probabilité statistique de gain. Tu es le seul décideur final de l’analyse principale.';
}
