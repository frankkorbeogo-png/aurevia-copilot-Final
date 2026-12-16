import {verifyBearerUser,assertActiveSession,json} from './_session-auth.mjs';
import {getMarketStatus} from '../../market-hours.js';
import {runAureviaCollaboration} from './ai-collaboration.mjs';
import {MARKET_IDS} from '../../market-catalog.js';
import {signScenarioAnalysisAttestation} from './_scenario-confrontation-proof.mjs';
const finite=n=>Number.isFinite(Number(n));
// Réduit les blocs de contexte facultatifs sans supprimer les données techniques utiles.
function compactAIContext(value, depth=0) {
 if (value == null || typeof value === 'boolean' || typeof value === 'number') return value;
 if (typeof value === 'string') return value.slice(0, 320);
 if (depth >= 4) return Array.isArray(value) ? value.length : '[contexte détaillé omis]';
 if (Array.isArray(value)) return value.slice(-8).map(v=>compactAIContext(v,depth+1));
 if (typeof value === 'object') return Object.fromEntries(Object.entries(value).slice(0,18).map(([k,v])=>[k,compactAIContext(v,depth+1)]));
 return String(value).slice(0,180);
}
export function compactMacroContext(value) {
 if (!value || typeof value !== 'object' || Array.isArray(value)) return compactAIContext(value);
 const ordered = { ...value };
 if (value.globalNews && Array.isArray(value.globalNews.articles)) {
  ordered.globalNews = { ...value.globalNews, articles: value.globalNews.articles.slice(0, 8) };
 }
 if (value.calendar && Array.isArray(value.calendar.events)) {
  ordered.calendar = { ...value.calendar, events: value.calendar.events.slice(0, 8) };
 }
 if (value.economicReleaseSchedule && Array.isArray(value.economicReleaseSchedule.events)) {
  ordered.economicReleaseSchedule = { ...value.economicReleaseSchedule, events: value.economicReleaseSchedule.events.slice(0, 8) };
 }
 return compactAIContext(ordered);
}
const allowed=new Set(MARKET_IDS);
export function cleanScenario(x,side,price){
 if(!x||x.direction!==side||!['BUY','SELL'].includes(x.direction))return null;
 const orderType=String(x.orderType||'').toUpperCase();
 const allowedOrders=new Set(['BUY MARKET','SELL MARKET','BUY LIMIT','SELL LIMIT','BUY STOP','SELL STOP','BUY STOP LIMIT','SELL STOP LIMIT']);
 const triggerPrice=x.triggerPrice==null?null:Number(x.triggerPrice),limitPrice=x.limitPrice==null?null:Number(x.limitPrice);
 const low=Number(x.entryZone?.low),high=Number(x.entryZone?.high),entry=Number(x.entry),sl=Number(x.stopLoss),tps=(x.takeProfits||[]).slice(0,3).map(Number),prob=x.estimatedWinRate==null?null:Number(x.estimatedWinRate);
 if(!allowedOrders.has(orderType)||!orderType.startsWith(side+' ')||!['BUY MARKET','SELL MARKET'].includes(orderType)&&orderType.includes('STOP')&&!Number.isFinite(triggerPrice)||orderType.includes('LIMIT')&&!Number.isFinite(limitPrice)||orderType.includes('STOP LIMIT')&&(!Number.isFinite(triggerPrice)||!Number.isFinite(limitPrice))||!['BUY MARKET','SELL MARKET'].includes(orderType)&&!orderType.includes('STOP')&&!Number.isFinite(limitPrice)||![low,high,entry,sl,...tps].every(Number.isFinite)||low<=0||high<low||entry<low||entry>high||sl<=0||!tps.length||(prob!==null&&(!Number.isFinite(prob)||prob<5||prob>95)))return null;
 if(side==='BUY'?(sl>=entry||tps.some(v=>v<=entry)):(sl<=entry||tps.some(v=>v>=entry)))return null;
 if(orderType==='BUY STOP LIMIT'&&(triggerPrice<=limitPrice||entry!==limitPrice)||orderType==='SELL STOP LIMIT'&&(triggerPrice>=limitPrice||entry!==limitPrice)||orderType.endsWith(' STOP')&&entry!==triggerPrice||orderType.endsWith(' LIMIT')&&!orderType.includes('STOP')&&entry!==limitPrice)return null;
 if(Math.abs(entry-price)>price*.08||Math.abs(sl-entry)>price*.05||Math.abs(high-low)>price*.03)return null;
 const rawComponents=Array.isArray(x.scoreComponents)?x.scoreComponents.slice(0,11).map(v=>({label:String(v.label||'').slice(0,160),passed:v.passed===true,weight:Number(v.weight),reasoning:String(v.reasoning||'').slice(0,300)})).filter(v=>v.label&&Number.isFinite(v.weight)&&v.weight>0):[];
 const totalWeight=rawComponents.reduce((sum,v)=>sum+v.weight,0);
 if(rawComponents.length<5||rawComponents.length>10||!Number.isFinite(totalWeight)||totalWeight<=0)return null;
 const scoreComponents=rawComponents.map(v=>({...v,weight:Number((v.weight*100/totalWeight).toFixed(2))}));
 const score=Math.max(0,Math.min(100,Math.round(scoreComponents.filter(v=>v.passed).reduce((sum,v)=>sum+v.weight,0))));
 return {status:'IDENTIFIED',side,score,scoreComponents,confidenceLabel:'Proposition AUREVIA · à valider',entryStatus:'WAITING_TRIGGER',probability:prob===null?null:Math.round(prob),probabilityStatus:prob===null?'NON_FOURNIE':'ESTIMATION_IA_NON_CALIBREE',probabilityRationale:String(x.probabilityRationale||(prob===null?'Aucune estimation fournie.':'Estimation subjective d’AUREVIA, non calibrée statistiquement.')).slice(0,1200),pendingOrderType:orderType,triggerPrice,limitPrice,entry,entryZoneLow:low,entryZoneHigh:high,stopLoss:sl,takeProfits:tps,reason:String(x.reason||'').slice(0,3000),humanReasoning:String(x.humanReasoning||'').slice(0,5000),activationConditions:Array.isArray(x.activationConditions)?x.activationConditions.slice(0,8).map(v=>String(v).slice(0,240)):[],entryTrigger:String(x.entryTrigger||'Attendre la mitigation de la zone puis une confirmation structurelle M5.').slice(0,600),invalidation:String(x.invalidation||'Scénario invalidé si le SL ou la structure M15 est franchi.').slice(0,600),riskReward:tps.map(v=>Number((Math.abs(v-entry)/Math.abs(entry-sl)).toFixed(2))),dataBasis:'Jusqu’à 500 bougies OHLC M15 clôturées, alignées sur la fenêtre commune',warning:'Estimation IA non calibrée ; proposition indicative, aucune exécution automatique.'};
}
export async function handler(event){
 if(event.httpMethod!=='POST')return json(405,{error:'Méthode non autorisée.'});
 let body;try{body=JSON.parse(event.body||'{}')}catch{return json(400,{error:'JSON invalide.'});}
 let ctx;try{ctx=await verifyBearerUser(event);await assertActiveSession(ctx);}catch(e){return json(e.statusCode||401,{error:e.message||'Session invalide.'});}
 const {instrument,frames,context={}}=body;
 if(!allowed.has(instrument)||!frames||typeof frames!=='object')return json(400,{error:'Les quatre unités H4, H1, M30 et M15 sont obligatoires.',code:'TIMEFRAME_HISTORY_INVALID'});
 const limits={H4:42,H1:168,M30:336,M15:500},minutes={H4:240,H1:60,M30:30,M15:15},COMMON_M15_WINDOW=500;
 if(!Array.isArray(frames.M15?.candles)||frames.M15.candles.length<250)return json(400,{error:`Historique M15 insuffisant : ${Array.isArray(frames.M15?.candles)?frames.M15.candles.length:0}/250 bougies clôturées minimum.`,code:'M15_HISTORY_BELOW_MINIMUM',minimum:250,received:Array.isArray(frames.M15?.candles)?frames.M15.candles.length:0});
 for(const tf of Object.keys(limits)){
  const f=frames[tf],candles=f?.candles;
  if(!Array.isArray(candles)||candles.length<30||candles.length>limits[tf])return json(400,{error:tf+' : historique OHLC absent ou hors limite.',code:'TIMEFRAME_HISTORY_INVALID',timeframe:tf,received:Array.isArray(candles)?candles.length:0,maximum:limits[tf]});
  const stamp=Date.parse(candles.at(-1)?.time||''),age=Date.now()-(stamp+minutes[tf]*60000);
  if(!Number.isFinite(stamp)||age< -5*60000||age>minutes[tf]*2.5*60000)return json(409,{error:tf+' : dernière bougie invalide ou trop ancienne.',code:'TIMEFRAME_HISTORY_STALE',timeframe:tf});
  let previous=-Infinity;
  for(const candle of candles){
   const t=Date.parse(candle?.time||'');
   if(!Number.isFinite(t)||t<=previous||![candle.open,candle.high,candle.low,candle.close].every(v=>Number.isFinite(Number(v)))||Number(candle.high)<Math.max(Number(candle.open),Number(candle.close))||Number(candle.low)>Math.min(Number(candle.open),Number(candle.close)))return json(400,{error:tf+' : bougies OHLC invalides ou désordonnées.',code:'TIMEFRAME_CANDLE_INVALID',timeframe:tf});
   previous=t;
  }
 }
 const commonM15=frames.M15.candles;
 if(commonM15.length>COMMON_M15_WINDOW)return json(400,{error:'La fenêtre M15 dépasse la limite de 500 bougies clôturées.',code:'COMMON_WINDOW_INVALID',maximum:COMMON_M15_WINDOW,received:commonM15.length});
 const commonStart=Date.parse(commonM15[0].time),commonEnd=Date.parse(commonM15.at(-1).time);
 for(const tf of Object.keys(limits)){
  const candles=frames[tf].candles,first=Date.parse(candles[0].time),last=Date.parse(candles.at(-1).time);
  if(first<commonStart||last>commonEnd)return json(400,{error:tf+' : historique hors de la fenêtre commune M15.',code:'COMMON_WINDOW_MISMATCH',timeframe:tf});
 }
 const marketStatus=getMarketStatus(instrument);if(!marketStatus.tradable)return json(409,{error:'Marché fermé. Aucune directive de trading ne peut être générée avant la réouverture.',code:'MARKET_CLOSED',marketStatus});
 const packed={};
 for(const tf of Object.keys(limits)){
  const f=frames[tf],last=f.candles.at(-1);
  packed[tf]={candles:f.candles.map(c=>({t:c.time,o:Number(c.open),h:Number(c.high),l:Number(c.low),c:Number(c.close),v:c.volume==null?null:Number(c.volume)})),indicators:compactAIContext(f.indicators||{}),structure:compactAIContext(f.structure||{}),patterns:compactAIContext((f.patterns||[]).slice(-10)),volumeProfile:compactAIContext(f.volumeProfile||null),fibonacci:compactAIContext(f.fibonacci||null),periodStart:f.periodStart||f.candles[0].time,periodEnd:f.periodEnd||last.time};
 }
 const m15=packed.M15.candles,last=m15.at(-1),prior=m15.at(-2);
 const payload={instrument,decisionTimeframe:'M15',frames:packed,period:{start:packed.M15.periodStart,end:packed.M15.periodEnd},context:{macro:compactMacroContext(context.macro||'non disponible')}};
 const system='AUREVIA COPILOT — pipeline séquentiel multi-unités H4 → H1 → M30 → M15, puis synthèse finale Cloudflare. Le serveur transmet chaque unité à son analyste dédié et conserve son rapport complet. Les quatre rapports sont obligatoires. M15 est l’unité de décision finale; M5 reste une confirmation d’entrée distincte après mitigation. Aucun ordre n’est exécuté. La synthèse finale Cloudflare décide BUY/SELL/WAIT et peut opposer un veto. Scores de confluence qualitatifs, jamais probabilités de gain. Fournis scénarios et niveaux uniquement s’ils sont défendables. JSON attendu {decision,summary,marketReading,noScenarioReason,watchDirectives,buy,sell,risks,missingData}.';
 try{
  const result=await runAureviaCollaboration({messages:[{role:'system',content:system},{role:'user',content:JSON.stringify(payload)}]});
  const out=result.data,buy=cleanScenario(out.buy,'BUY',last.c),sell=cleanScenario(out.sell,'SELL',last.c);
  let decision=['BUY','SELL','WAIT'].includes(out.decision)?out.decision:'WAIT';
  if(decision==='BUY'&&!buy)decision='WAIT';if(decision==='SELL'&&!sell)decision='WAIT';
  const collaboration=out.collaboration&&typeof out.collaboration==='object'?{...out.collaboration,decisionAfterSynthesis:decision}:null;
  let analysisAttestation=null;
  try{analysisAttestation=signScenarioAnalysisAttestation({userId:ctx.user.id,instrument,candidates:{buy,sell}});}catch(error){console.error('[AUREVIA ai-analysis] attestation non émise',error.message);}
  const providerStatus=collaboration?.providerStatus||{};
  const providerDiagnostics={attempts:Object.entries(providerStatus).map(([stage,a])=>({stage,provider:a.provider||stage,status:a.ok?'OK':'ÉCHEC',code:a.code||null,elapsedMs:Number.isFinite(Number(a.latencyMs))?Number(a.latencyMs):null,issue:a.error||null,model:a.model||null,usage:a.usage||null}))};
  const watchDirectives=Array.isArray(out.watchDirectives)?out.watchDirectives.slice(0,6).map(x=>({condition:String(x.condition||'').slice(0,280),expectedReaction:String(x.expectedReaction||'').slice(0,280),confirmation:String(x.confirmation||'').slice(0,280),invalidation:String(x.invalidation||'').slice(0,280)})).filter(x=>x.condition||x.confirmation):[];
  return json(200,{decision,analysisAttestation,candleCountM15:m15.length,candleHistoryTarget:COMMON_M15_WINDOW,candleHistoryComplete:m15.length===COMMON_M15_WINDOW,commonWindowM15Bars:COMMON_M15_WINDOW,frameCandleCounts:Object.fromEntries(Object.entries(packed).map(([tf,f])=>[tf,f.candles.length])),period:payload.period,summary:String(out.summary||'').slice(0,4000),marketReading:String(out.marketReading||'').slice(0,10000),noScenarioReason:String(out.noScenarioReason||'').slice(0,1200),watchDirectives,risks:Array.isArray(out.risks)?out.risks.slice(0,10):[],missingData:Array.isArray(out.missingData)?out.missingData.slice(0,10):[],scenarios:{buy,sell},providerDiagnostics,provider:'AUREVIA · Cloudflare synthèse finale',decisionTimeframe:'M15',probabilityDisclaimer:'Score qualitatif non calibré statistiquement ; aucune probabilité de gain démontrée.'});
 }catch(e){
  console.error('[AUREVIA ai-analysis] échec pipeline séquentiel',JSON.stringify({code:e.code,attempts:e.attempts||[]}));
  return json(e.statusCode||502,{error:'Analyse temporairement indisponible. Vérifiez les données et réessayez plus tard.',code:e.code||'AI_ERROR',retryable:true,providerDiagnostics:{attempts:(Array.isArray(e.attempts)?e.attempts:[]).map((a,index)=>({stage:a.timeframe||a.stage||`ÉTAPE ${index+1}`,provider:a.provider||a.name||a.timeframe||'fournisseur',status:a.ok===true?'OK':'ÉCHEC',code:a.code||null,elapsedMs:Number.isFinite(Number(a.latencyMs??a.elapsedMs))?Number(a.latencyMs??a.elapsedMs):null,issue:a.error||a.issue||null}))}});
 }
}
