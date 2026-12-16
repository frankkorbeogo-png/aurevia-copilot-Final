import {verifyBearerUser,assertActiveSession,json} from './_session-auth.mjs';
import {runAureviaAI} from './_ai-provider.mjs';
import {signScenarioConfrontationProof,verifyScenarioAnalysisAttestation} from './_scenario-confrontation-proof.mjs';
const clean=(v,max=1800)=>String(v??'').trim().slice(0,max);
const consumeAnalysisAttestation=async({nonce,userId,expiresAt})=>{
 const url=String(process.env.SUPABASE_URL||'').trim(),serviceKey=String(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();
 if(!url||!serviceKey)throw new Error('Supabase indisponible pour protéger la preuve contre le rejeu.');
 const response=await fetch(`${url}/rest/v1/rpc/aurevia_consume_scenario_analysis_attestation`,{method:'POST',headers:{apikey:serviceKey,authorization:`Bearer ${serviceKey}`,'content-type':'application/json'},body:JSON.stringify({p_nonce:nonce,p_user_id:userId,p_expires_at:new Date(expiresAt).toISOString()})});
 if(!response.ok)throw new Error(`Consommation de l’attestation refusée (${response.status}).`);
 const consumed=await response.json();
 if(consumed!==true)throw new Error('Cette attestation a déjà servi à émettre une preuve de confrontation.');
};

const allowed=new Set(['XAUUSD','XAGUSD','EURUSD','GBPUSD','USDJPY','AUDUSD','USDCAD','USDCHF','NZDUSD','EURGBP','EURJPY','GBPJPY','US30','NAS100','SPX500','BTCUSD','ETHUSD']);
export async function handler(event){
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode non autorisée.'});
 let body;try{body=JSON.parse(event.body||'{}')}catch{return json(400,{error:'JSON invalide.'});}
 let ctx;try{ctx=await verifyBearerUser(event);await assertActiveSession(ctx);}catch(e){return json(e.statusCode||401,{error:e.message||'Session invalide.'});}
 const {instrument,userAnalysis,aiAnalysis,analysisAttestation}=body||{};if(!allowed.has(instrument)||!userAnalysis||!aiAnalysis)return json(400,{error:'Analyse personnelle ou analyse initiale manquante.'});
 const direction=clean(userAnalysis.direction,10),candidate=aiAnalysis.scenarios?.[direction.toLowerCase()];
 if(!['BUY','SELL'].includes(direction)||candidate?.status!=='IDENTIFIED')return json(400,{error:'Aucun scénario BUY/SELL identifié à confronter.'});
 const attestation=verifyScenarioAnalysisAttestation(analysisAttestation,{userId:ctx.user.id,instrument,direction,candidate});
 if(!attestation.ok)return json(403,{error:'Analyse initiale non attestée par le serveur ou expirée. Relancez l’analyse AUREVIA.',code:'AI_ANALYSIS_ATTESTATION_REQUIRED'});
 const user={timeframe:clean(userAnalysis.timeframe,10),direction:clean(userAnalysis.direction,10),entry:clean(userAnalysis.entry,40),zoneLow:clean(userAnalysis.zoneLow,40),zoneHigh:clean(userAnalysis.zoneHigh,40),orderType:clean(userAnalysis.orderType,30),sl:clean(userAnalysis.sl,40),tp:clean(userAnalysis.tp,120),structure:clean(userAnalysis.structure),reason:clean(userAnalysis.reason,3000),invalidation:clean(userAnalysis.invalidation,1200)};
 const ai={decision:clean(aiAnalysis.decision,10),summary:clean(aiAnalysis.summary,2500),marketReading:clean(aiAnalysis.marketReading,3500),scenarios:aiAnalysis.scenarios||{},risks:Array.isArray(aiAnalysis.risks)?aiAnalysis.risks.slice(0,8).map(x=>clean(x,300)):[]};
 const system=`Tu es le second analyste senior indépendant d'AUREVIA. Tu conduis une véritable confrontation intellectuelle entre ton analyse de marché initiale et celle du trader. Ne cherche jamais à lui faire plaisir et ne défends pas ton premier avis par ego. Identifie précisément accords, désaccords, hypothèses, éléments oubliés et informations manquantes. Dis explicitement si son observation améliore ton analyse, si tu maintiens ton avis ou si tu révises ta conclusion. La décision et les niveaux chiffrés de trading restent fondés sur M15 uniquement ; le timeframe choisi par le trader est son point de vue et doit être contextualisé sans fusionner ses chiffres aux calculs M15. Ne fabrique aucun prix, aucune donnée ni probabilité. Tu peux recommander de conserver, surveiller ou rejeter un scénario, mais ne modifie pas les niveaux chiffrés dans cette confrontation : toute modification de niveaux nécessitera une nouvelle analyse M15. Rédige une synthèse humaine, nuancée et exploitable en français. Réponds uniquement en JSON valide avec les clés: verdict (ACCORD|DESACCORD|PARTIEL|REVISION|INSUFFISANT), agreements (array), disagreements (array), overlooked (array), traderContribution (string), groqPosition (string), finalConclusion (string), watchConditions (array), summary (string).`;
 try {
  const result=await runAureviaAI({messages:[{role:'system',content:system},{role:'user',content:JSON.stringify({instrument,decisionTimeframe:'M15',aiAnalysis:ai,traderAnalysis:user})}],temperature:0.35,max_tokens:2200,providerIds:['groq','zai','gemini']});
  const out=result.data;
  const verdict=['ACCORD','DESACCORD','PARTIEL','REVISION','INSUFFISANT'].includes(out.verdict)?out.verdict:'INSUFFISANT';
  const arr=k=>Array.isArray(out[k])?out[k].slice(0,8).map(x=>clean(x,500)):[];
  const candidate=ai.scenarios?.[user.direction.toLowerCase()];
  let confrontationProof=null;
  if(['ACCORD','PARTIEL'].includes(verdict)&&candidate?.status==='IDENTIFIED'){
   try{if(Number(user.zoneLow)!==Number(candidate.entryZoneLow)||Number(user.zoneHigh)!==Number(candidate.entryZoneHigh))throw new Error('La zone personnelle doit correspondre à la zone du scénario M15 attesté.');
    const signedProof=signScenarioConfrontationProof({userId:ctx.user.id,instrument,direction:user.direction,zoneLow:user.zoneLow,zoneHigh:user.zoneHigh,candidate,analysisNonce:attestation.payload.nonce});
    await consumeAnalysisAttestation({nonce:attestation.payload.nonce,userId:ctx.user.id,expiresAt:attestation.payload.expiresAt});
    confrontationProof=signedProof;}
   catch(error){console.error('[AUREVIA ai-confrontation] preuve non émise',error.message);}
  }
  return json(200,{provider:'AUREVIA',independentProvider:result.provider,independentModel:result.model,instrument,timeframe:'M15',verdict,confrontationProof,agreements:arr('agreements'),disagreements:arr('disagreements'),overlooked:arr('overlooked'),traderContribution:clean(out.traderContribution,1800),groqPosition:clean(out.groqPosition,1800),finalConclusion:clean(out.finalConclusion,2400),watchConditions:arr('watchConditions'),summary:clean(out.summary,4000),numericLevelsChanged:false,notice:'Les niveaux M15 initiaux restent inchangés ; une nouvelle analyse est requise pour les recalculer.'});
 } catch(error) {
  console.error('[AUREVIA ai-confrontation] échec multi-fournisseur',JSON.stringify({code:error.code,attempts:error.attempts||[]}));
  return json(error.statusCode||502,{error:error.message||'Moteur IA temporairement indisponible.',code:error.code||'AI_ERROR',providerDiagnostics:{attempts:error.attempts||[],elapsedMs:error.elapsedMs||null}});
 }
}
