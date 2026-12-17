export function validateM5AIConsensus({scenario,lead,review,audit,atr=null}){
 const direction=String(scenario?.direction||'').toUpperCase();
 const scenarioLow=Number(scenario?.entryZoneLow??scenario?.entry_low);
 const scenarioHigh=Number(scenario?.entryZoneHigh??scenario?.entry_high);
 const stopLoss=Number(scenario?.stopLoss??scenario?.stop_loss);
 const takeProfits=scenario?.takeProfits??scenario?.take_profits;
 const targets=Array.isArray(takeProfits)?takeProfits.map(Number):[];
 const price=Number(lead?.entryPrice),low=Number(lead?.entryZoneLow),high=Number(lead?.entryZoneHigh);
 const scenarioBoundsValid=Number.isFinite(scenarioLow)&&scenarioLow>0&&Number.isFinite(scenarioHigh)&&scenarioHigh>=scenarioLow;
 const validPrice=scenarioBoundsValid&&Number.isFinite(price)&&price>0&&Number.isFinite(low)&&Number.isFinite(high)&&low>0&&high>=low&&low<=price&&price<=high&&low>=scenarioLow&&high<=scenarioHigh;
 const tp1=targets[0];
 const levelsValid=Number.isFinite(stopLoss)&&stopLoss>0&&Number.isFinite(tp1)&&tp1>0&&(direction==='BUY'?stopLoss<price&&price<tp1:direction==='SELL'?stopLoss>price&&price>tp1:false);
 const reviewPrice=Number(review?.entryPrice);
 const atrValue=Number(atr);
 const tolerance=Math.max(Number.isFinite(price)&&price>0?Math.abs(price)*0.00015:0,Number.isFinite(atrValue)&&atrValue>0?atrValue*0.25:0);
 const priceAgreement=Number.isFinite(reviewPrice)&&reviewPrice>0&&Number.isFinite(price)&&Math.abs(reviewPrice-price)<=tolerance;
 const reviewBlockersValid=review?.criticalBlockers==null||Array.isArray(review.criticalBlockers);
 const auditBlockersValid=audit?.criticalBlockers==null||Array.isArray(audit.criticalBlockers);
 const reviewBlockers=Array.isArray(review?.criticalBlockers)?review.criticalBlockers.filter(Boolean):[];
 const auditBlockers=Array.isArray(audit?.criticalBlockers)?audit.criticalBlockers.filter(Boolean):[];
 const reviewClear=review?.decision==='CONFIRM'&&review?.verdict==='CONFIRME'&&priceAgreement&&reviewBlockersValid&&reviewBlockers.length===0;
 const auditClear=audit?.decision==='CONFIRM'&&audit?.veto===false&&auditBlockersValid&&auditBlockers.length===0;
 const blockers=[...reviewBlockers,...auditBlockers].slice(0,12);
 const scores=[Number(lead?.score),Number(review?.score),Number(audit?.score)];
 const allScores=scores.every(v=>Number.isFinite(v)&&v>=0&&v<=100);
 const score=allScores?Math.round(scores[0]*0.4+scores[1]*0.3+scores[2]*0.3):0;
 const leadScoreValid=Number.isFinite(scores[0])&&scores[0]>=65&&scores[0]<=100;
 const reviewScoreValid=Number.isFinite(scores[1])&&scores[1]>=60&&scores[1]<=100;
 const auditScoreValid=Number.isFinite(scores[2])&&scores[2]>=60&&scores[2]<=100;
 const confirmed=lead?.decision==='CONFIRM'&&reviewClear&&auditClear&&validPrice&&levelsValid&&leadScoreValid&&reviewScoreValid&&auditScoreValid&&!blockers.length;
 const components=[
  {label:'Proposition IA principale (Groq)',passed:lead?.decision==='CONFIRM'&&validPrice&&leadScoreValid,weight:40,score:Number.isFinite(scores[0])?scores[0]:0,reasoning:String(lead?.reasoning||'').slice(0,300)},
  {label:'Contre-analyse et accord sur le prix (OpenRouter)',passed:reviewClear&&reviewScoreValid,weight:30,score:Number.isFinite(scores[1])?scores[1]:0,reasoning:String(review?.reasoning||'').slice(0,300)},
  {label:'Contrôle indépendant des risques (Cloudflare)',passed:auditClear&&auditScoreValid,weight:30,score:Number.isFinite(scores[2])?scores[2]:0,reasoning:String(audit?.reasoning||audit?.vetoReason||'').slice(0,300)}
 ];
 const reasons=[];
 if(!scenarioBoundsValid||!validPrice)reasons.push('prix proposé absent ou hors de la zone M15');
 if(!levelsValid)reasons.push('prix incompatible avec le SL ou le TP1');
 if(!reviewClear)reasons.push(priceAgreement?'contre-analyse OpenRouter non concluante':'désaccord sur le prix entre Groq et OpenRouter');
 if(!auditClear)reasons.push(audit?.vetoReason||'contrôle Cloudflare non validé');
 if(!allScores)reasons.push('scores IA absents ou hors de l’intervalle 0–100');
 if(!leadScoreValid||!reviewScoreValid||!auditScoreValid)reasons.push('seuil de qualité IA non atteint');
 if(blockers.length)reasons.push(...blockers.map(x=>String(x).slice(0,180)));
 return {confirmed,score,entryReference:confirmed?price:null,entryZoneLow:validPrice?low:null,entryZoneHigh:validPrice?high:null,reason:confirmed?'Entrée M5 proposée par Groq, prix corroboré par OpenRouter et risque accepté par Cloudflare.':'ATTENDRE : '+(reasons.length?reasons.join(' ; '):'consensus M5 non validé'),components,priceAgreement,priceTolerance:tolerance,blockers};
}
