import { configuredAIProviders } from './_ai-provider.mjs';
import {validateM5AIConsensus} from '../../m5-entry-validation.js';
import {validateAnalystReport,validateFinalSynthesis,analystRolePrompt,arbitrationPrompt} from './ai-contracts.mjs';

const clean=(v,n=900)=>String(v??'').replace(/[\\r\\n\\t]+/g,' ').slice(0,n);
const clamp=v=>Number.isFinite(Number(v))?Math.max(0,Math.min(100,Math.round(Number(v)))):null;
export function parseJson(s){
 const raw=String(s||'').trim().replace(/^\uFEFF/,'').replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
 const a=raw.indexOf('{'),b=raw.lastIndexOf('}');
 if(a<0||b<a)throw new Error('Réponse JSON inexploitable.');
 return JSON.parse(raw.slice(a,b+1));
}
const CANDLE_HISTORY_SIZE=500;
const PRIORITY_FIELDS=['trend','bias','direction','ema20','ema50','ema100','ema200','rsi','rsi14','macd','bollinger','atr','adx','bos','choch','breaks','sweeps','supports','resistances','orderBlocks','order_blocks','fvgs','liquidity','poc','vah','val','hvn','lvn','lastCandleTime','available','freshness','asOf','usableForDirectionalBias'];
function boundedValue(value,{depth=0,maxDepth=2,arrayLimit=5,stringLimit=420}={}){
 if(value==null||typeof value==='boolean')return value;
 if(typeof value==='number')return Number.isFinite(value)?value:null;
 if(typeof value==='string')return value.slice(0,stringLimit);
 if(depth>=maxDepth)return undefined;
 if(Array.isArray(value))return value.slice(-arrayLimit).map(v=>boundedValue(v,{depth:depth+1,maxDepth,arrayLimit,stringLimit})).filter(v=>v!==undefined);
 if(typeof value==='object'){
  const keys=Object.keys(value),ordered=[...PRIORITY_FIELDS.filter(k=>Object.hasOwn(value,k)),...keys.filter(k=>!PRIORITY_FIELDS.includes(k))].slice(0,18);
  const out={};for(const key of ordered){const item=boundedValue(value[key],{depth:depth+1,maxDepth,arrayLimit,stringLimit});if(item!==undefined)out[key]=item;}return out;
 }
 return undefined;
}
function compactCandleHistory(candles,{precision=7,withTimestamps=true}={}){
 if(!Array.isArray(candles)||candles.length<30||candles.length>CANDLE_HISTORY_SIZE)throw Object.assign(new Error('Historique OHLC invalide : entre 30 et 500 bougies sont autorisées.'),{code:'FRAME_HISTORY_INCOMPLETE'});
 const rows=[];let previousTime=null;
 for(const candle of candles){
  const tRaw=Array.isArray(candle)?candle[0]:candle?.t;
  const time=typeof tRaw==='number'?(tRaw>1e12?Math.floor(tRaw/1000):Math.floor(tRaw)):Math.floor(Date.parse(tRaw)/1000);
  const values=Array.isArray(candle)?candle.slice(1,5):[candle?.o,candle?.h,candle?.l,candle?.c];
  const nums=values.map(v=>Number.isFinite(Number(v))?Number(Number(v).toPrecision(precision)):NaN);
  if(!Number.isFinite(time)||nums.some(v=>!Number.isFinite(v))||nums[1]<Math.max(nums[0],nums[3])||nums[2]>Math.min(nums[0],nums[3]))throw Object.assign(new Error('Bougie M15 invalide dans le contexte IA.'),{code:'M15_CANDLE_INVALID'});
  const timeField=withTimestamps?(previousTime===null?time:time-previousTime):undefined;
  if(previousTime!==null&&time<=previousTime)throw Object.assign(new Error('Horodatages M15 non croissants.'),{code:'M15_CANDLE_ORDER_INVALID'});
  rows.push(withTimestamps?[timeField,...nums]:nums);previousTime=time;
 }
 return rows;
}
function compactCriticPayload(data,aggressive=false){
 const market=data.marketSummary||{};
 const compactScenario=x=>x&&typeof x==='object'?{
  direction:x.direction,entryZone:boundedValue(x.entryZone,{maxDepth:2,arrayLimit:4,stringLimit:180}),
  entry:x.entry,stopLoss:x.stopLoss,takeProfits:Array.isArray(x.takeProfits)?x.takeProfits.slice(0,3):[],
  reason:String(x.reason||'').slice(0,500)
 }:null;
 const compactAnalysis=x=>x&&typeof x==='object'?{
  decision:x.decision,summary:String(x.summary||'').slice(0,700),
  marketReading:String(x.marketReading||'').slice(0,aggressive?900:1500),
  buy:compactScenario(x.buy),sell:compactScenario(x.sell),
  riskLevel:x.riskLevel,veto:x.veto,vetoReason:String(x.vetoReason||'').slice(0,300),
  criticalBlockers:Array.isArray(x.criticalBlockers)?x.criticalBlockers.slice(0,4):[],
  risks:Array.isArray(x.risks)?x.risks.slice(0,4):[],
  missingData:Array.isArray(x.missingData)?x.missingData.slice(0,4):[]
 }:null;
 return {
  marketSummary:{
   instrument:market.instrument,timeframe:market.timeframe,candleCountM15:market.candleCountM15,
   latestCandles:Array.isArray(market.latestCandles)?market.latestCandles.slice(-12):[],
   indicators:boundedValue(market.indicators,{maxDepth:3,arrayLimit:4,stringLimit:180}),
   structure:boundedValue(market.structure,{maxDepth:3,arrayLimit:4,stringLimit:180}),
   patterns:Array.isArray(market.patterns)?market.patterns.slice(-4).map(x=>String(x).slice(0,160)):[],
   context:{timeframes:boundedValue(market.context?.timeframes,{maxDepth:3,arrayLimit:3,stringLimit:160}),
    macro:market.context?.macro?{dxy:boundedValue(market.context.macro.dxy,{maxDepth:1,arrayLimit:2,stringLimit:120}),notice:String(market.context.macro.notice||'').slice(0,160)}:null}
  },
  groqAnalysis:compactAnalysis(data.groqAnalysis),
  cloudflareIndependentAnalysis:compactAnalysis(data.cloudflareIndependentAnalysis),
  selectedPrimary:data.selectedPrimary
 };
}
export function compactRoleMessages(messages,role,aggressive=false){
 return messages.map(message=>{
  if(message.role==='system'){
   const content=String(message.content||'');
   if(!aggressive)return {...message,content};
   if(role==='groq')return {...message,content:'AUREVIA COPILOT. Analyse en français, JSON valide, aucune invention. Tu es l’analyste dédié M30 (maximum 336 bougies clôturées) dans le pipeline H4 → H1 → M30 → M15. Analyse exclusivement l’historique M30 transmis sous forme [horodatage epoch ou delta secondes, open, high, low, close], dans l’ordre chronologique. Les rapports H4 et H1 sont des contextes précédents à auditer, pas des unités facultatives. N’affirme jamais avoir analysé M15 ni produire la décision finale. Étudie liquidité externe/interne, equal highs/lows, sweeps, displacement, FVG, order blocks et zones de réaction uniquement si les données les montrent. Identifie les invalidations et transmets tes constats à l’étape suivante. WAIT si les données M30 sont invalides, périmées ou insuffisantes. Score 0-100 = qualité de lecture/confluence, jamais probabilité de gain. Aucun ordre exécuté. JSON: {timeframe:"M30",decision:"BUY|SELL|WAIT",summary,marketReading,trend,trendStrength,structure,liquidity,keyLevels,indicators,scenarios:{buy,sell},selectedScenario,criticalBlockers:[],risks:[],agreements:[],disagreements:[],confidenceScore,reasoning}.'};
   if(role==='openrouter')return {...message,content:'Tu es l’analyste contradicteur indépendant d’AUREVIA. Analyse directement les données fournies sans attendre ni copier les autres IA. Cherche les faiblesses, les invalidations et les raisons de contredire un scénario fragile. Réponds uniquement en JSON valide, sans inventer de données. Format: {decision:"BUY|SELL|WAIT",verdict:"CONFIRME|NUANCE|CONTESTE",alternativeDecision:"BUY|SELL|WAIT",summary,marketReading,agreements:[],disagreements:[],criticalBlockers:[],reasoning,marketReadingScore,buyConfirmationScore,sellConfirmationScore,alternativeScenario:null|{direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],reason}}.'};
   if(role==='gemini')return {...message,content:'Tu es Gemini, analyste indépendant d’AUREVIA. Construis ta propre analyse des données reçues, sans consulter ni imiter les conclusions des autres IA. Identifie biais, contexte, scénarios BUY/SELL/WAIT, niveaux et invalidations. N’invente aucune donnée. Réponds uniquement en JSON valide: {decision:"BUY|SELL|WAIT",summary,marketReading,verdict:"CONFIRME|NUANCE|CONTESTE",agreements:[],disagreements:[],criticalBlockers:[],risks:[],marketReadingScore,buyConfirmationScore,sellConfirmationScore,buy:null|{direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],reason},sell:null|{direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],reason}}.'};
   if(role==='zai')return {...message,content:'Tu es Z.AI (GLM), analyste indépendant et contradicteur d’AUREVIA. Effectue une lecture autonome des données reçues. Recherche les signaux contradictoires, les risques cachés, les invalidations et les scénarios alternatifs. N’invente aucune donnée et ne prétends pas avoir vu les réponses des autres IA. Réponds uniquement en JSON valide: {decision:"BUY|SELL|WAIT",summary,marketReading,verdict:"CONFIRME|NUANCE|CONTESTE",agreements:[],disagreements:[],criticalBlockers:[],risks:[],marketReadingScore,buyConfirmationScore,sellConfirmationScore,buy:null|{direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],reason},sell:null|{direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],reason}}.'};
   return {...message,content:content.length>5000?content.slice(0,3500)+'\n[Instructions compactées]\n'+content.slice(-1200):content};
  }
  let data;try{data=JSON.parse(String(message.content||''));}catch{return {...message,content:String(message.content||'').slice(0,aggressive?2500:6000)};}
  if(role==='openrouter'&&data.marketSummary){
   data=compactCriticPayload(data,aggressive);
  }else if(Array.isArray(data.candles)||(role==='groq'&&Array.isArray(data.history?.candles))){
   // Groq est l'analyste M30 : compacter l'historique imbriqué réellement transmis par le pipeline séquentiel.
   if(role==='groq'&&aggressive){
    const nested=Boolean(data.history&&Array.isArray(data.history.candles));
    const original=nested?data.history:data;
    if(original.candles.length>336)throw Object.assign(new Error('Historique M30 supérieur à 336 bougies.'),{code:'FRAME_HISTORY_INCOMPLETE'});
    const candles=compactCandleHistory(original.candles,{precision:7,withTimestamps:true});
    const compactHistory={
     timeframe:'M30',candleCount:candles.length,
     candleEncoding:'Up to 336 chronological M30 OHLC candles. Row 1: [epoch seconds, open, high, low, close]. Following rows: [delta seconds from prior candle, open, high, low, close].',
     candles,
     indicators:boundedValue(original.indicators,{maxDepth:3,arrayLimit:4,stringLimit:160}),
     structure:boundedValue(original.structure,{maxDepth:3,arrayLimit:4,stringLimit:160}),
     patterns:Array.isArray(original.patterns)?original.patterns.slice(-5):[],
     volumeProfile:boundedValue(original.volumeProfile,{maxDepth:2,arrayLimit:3,stringLimit:120}),
     fibonacci:boundedValue(original.fibonacci,{maxDepth:2,arrayLimit:3,stringLimit:120}),
     lastClose:original.lastClose??null,periodStart:original.periodStart??null,periodEnd:original.periodEnd??null
    };
    if(nested){
     data={instrument:data.instrument,timeframe:'M30',history:compactHistory,previousReports:boundedValue(data.previousReports,{maxDepth:4,arrayLimit:5,stringLimit:180}),macro:boundedValue(data.macro,{maxDepth:3,arrayLimit:4,stringLimit:140})};
    }else{
     data={instrument:data.instrument,decisionTimeframe:'M30',...compactHistory,context:boundedValue(data.context,{maxDepth:3,arrayLimit:4,stringLimit:140})};
    }
   }else{
    if(Array.isArray(data.patterns))data.patterns=data.patterns.slice(-5);
    data.indicators=boundedValue(data.indicators,{maxDepth:3,arrayLimit:5,stringLimit:220});
    data.structure=boundedValue(data.structure,{maxDepth:3,arrayLimit:5,stringLimit:220});
    data.patterns=boundedValue(data.patterns,{maxDepth:2,arrayLimit:4,stringLimit:160});
    data.volumeProfile=boundedValue(data.volumeProfile,{maxDepth:2,arrayLimit:3,stringLimit:120});
    data.fibonacci=boundedValue(data.fibonacci,{maxDepth:2,arrayLimit:3,stringLimit:120});
    data.context=boundedValue(data.context,{maxDepth:3,arrayLimit:4,stringLimit:180});
   }
  }
  return {...message,content:JSON.stringify(data)};
 });
}
function safeProviderError(status,payload){
 const raw=String(payload?.error?.message||payload?.message||'').replace(/[\\r\\n\\t]+/g,' ').replace(/Bearer\\s+\\S+/gi,'Bearer [masqué]').slice(0,140);
 const providerCode=String(payload?.error?.code??payload?.code??'');
 if(status===413)return 'Requête trop volumineuse (HTTP 413)';
 if(status===429&&providerCode==='1113')return 'Quota ou solde Z.AI épuisé : vérifier la facturation et les limites du compte.';
 if(status===429&&providerCode==='1302')return 'Limite de fréquence Z.AI atteinte (1302) : nouvelle tentative espacée.';
 if(status===429&&providerCode==='1305')return 'Service Z.AI temporairement surchargé (1305) : nouvelle tentative espacée.';
 if(status===429)return 'Limite ou quota fournisseur atteint (HTTP 429)'+(raw?' : '+raw:'');
 if(status===401||status===403)return 'Authentification ou permission refusée (HTTP '+status+')';
 if(status>=500)return 'Erreur temporaire du fournisseur (HTTP '+status+')';
 return 'Requête refusée (HTTP '+status+')'+(raw?' : '+raw:'');
}
async function ask(p,messages,timeout=18000,options={}){
 const aggressive=options.aggressive===true;
 const selected=options.preserveSystem===true?messages:compactRoleMessages(messages,p.id,aggressive);
 const body={model:p.model,messages:selected,temperature:0.2,stream:false};
 if(p.id==='groq'){
  body.max_completion_tokens=aggressive?2200:1800;
  if(p.model.startsWith('openai/gpt-oss-')){body.reasoning_effort='low';body.include_reasoning=false;body.response_format={type:'json_object'};}
 }else if(p.id==='cloudflare'){body.max_tokens=aggressive?1200:1600;}
 else {body.max_tokens=p.id==='zai'?(aggressive?500:650):(aggressive?2400:1800);if(p.id==='zai'||p.id==='openrouter')body.response_format={type:'json_object'};}
 const headers={authorization:'Bearer '+p.key,'content-type':'application/json'};
 if(p.id==='openrouter'){headers['HTTP-Referer']='https://aurevia-copilot-ia.netlify.app';headers['X-Title']='AUREVIA COPILOT';}
 const serialized=JSON.stringify(body);
 const started=Date.now();
 let r,j={},responseText='',retryCount=0;
 try{
  const maxAttempts=2;
  for(let attempt=0;attempt<maxAttempts;attempt++){
   const remaining=timeout-(Date.now()-started);
   if(remaining<1500)break;
   const isGemini=p.id==='gemini';
   const isOpenRouter=p.id==='openrouter';
   const requestTimeout=isGemini?Math.max(700,Math.min(7500,remaining-(attempt===0?4500:0))):isOpenRouter?Math.max(700,Math.min(5500,remaining-(attempt===0?1800:0))):remaining;
   try{
    r=await fetch(p.url,{method:'POST',headers,body:serialized,signal:AbortSignal.timeout(requestTimeout)});
    responseText=await r.text();j={};try{j=JSON.parse(responseText);}catch{}
   }catch(error){
    const timedOut=error?.name==='TimeoutError'||error?.name==='AbortError'||error?.cause?.code==='ETIMEDOUT';
    if((isGemini||isOpenRouter)&&timedOut&&attempt===0&&remaining>requestTimeout+1500){
     retryCount++;
     await new Promise(resolve=>setTimeout(resolve,350));
     continue;
    }
    throw error;
   }
   const providerCode=String(j?.error?.code??j?.code??'');
   const providerMessage=String(j?.error?.message||j?.message||responseText);
   const geminiHardQuota=/billing|daily quota|per day|per month|quota exceeded|limit:\\s*0|insufficient quota|payment required/i.test(providerMessage);
   const retryableGemini=isGemini&&(r.status===503||(r.status===429&&!geminiHardQuota&&/RESOURCE_EXHAUSTED|high demand|overloaded|rate.?limit|temporarily unavailable|try again/i.test(providerMessage)));
   const retryableZai=p.id==='zai'&&r.status===429&&['1302','1305'].includes(providerCode);
   const openRouterHardQuota=/insufficient credits|no credits|credit balance|payment required|quota exceeded|billing/i.test(providerMessage);
   const retryableOpenRouter=isOpenRouter&&([408,425,500,502,503,504].includes(r.status)||(r.status===429&&!openRouterHardQuota&&(/rate.?limit|temporarily|try again|too many requests/i.test(providerMessage)||Number(r.headers.get('retry-after'))>0)));
   const retryable=retryableGemini||retryableZai||retryableOpenRouter;
   const retryAfter=Number(r.headers.get('retry-after'));
   const delay=Number.isFinite(retryAfter)&&retryAfter>0?Math.min(1800,retryAfter*1000):retryableGemini?500:p.id==='zai'&&providerCode==='1305'?900:350;
   if(attempt<maxAttempts-1&&retryable&&remaining>delay+1500){retryCount++;await new Promise(resolve=>setTimeout(resolve,delay));continue;}
   break;
  }
 }catch(e){
  const causeCode=String(e?.cause?.code||e?.cause?.errno||'').slice(0,80)||null;
  const errorName=String(e?.name||'Error').slice(0,80);
  const timedOut=errorName==='TimeoutError'||errorName==='AbortError'||causeCode==='ETIMEDOUT';
  const networkDiagnostics={kind:timedOut?'TIMEOUT':'NETWORK_FAILURE',errorName,causeCode,elapsedMs:Date.now()-started,timeoutMs:timeout,requestBytes:Buffer.byteLength(serialized,'utf8'),model:p.model,endpointHost:(()=>{try{return new URL(p.url).host;}catch{return 'unknown';}})()};
  throw Object.assign(new Error(p.name+' '+(timedOut?'délai dépassé':'erreur réseau')+(causeCode?' ('+causeCode+')':'')),{code:timedOut?'PROVIDER_TIMEOUT':'PROVIDER_NETWORK_ERROR',networkDiagnostics});
 }
 if(!r){throw Object.assign(new Error(p.name+' : budget insuffisant pour une tentative fournisseur.'),{code:'PROVIDER_RETRY_BUDGET_EXHAUSTED'});}
 const usage=j?.usage&&typeof j.usage==='object'?{promptTokens:Number.isFinite(Number(j.usage.prompt_tokens))?Number(j.usage.prompt_tokens):null,completionTokens:Number.isFinite(Number(j.usage.completion_tokens))?Number(j.usage.completion_tokens):null,totalTokens:Number.isFinite(Number(j.usage.total_tokens))?Number(j.usage.total_tokens):null}:null;
 const diagnostics={requestBytes:Buffer.byteLength(serialized,'utf8'),responseBytes:Buffer.byteLength(responseText,'utf8'),httpStatus:r.status,providerErrorCode:String(j?.error?.code??j?.code??'')||null,retryCount,contentType:r.headers.get('content-type')||null,latencyMs:Date.now()-started,compacted:aggressive,responseIsJson:Boolean(responseText.trim().startsWith('{')||responseText.trim().startsWith('[')),usage};
 if(!r.ok)throw Object.assign(new Error(safeProviderError(r.status,j)),{providerStatus:r.status,diagnostics});
 if(!diagnostics.responseIsJson)throw Object.assign(new Error(p.name+' réponse HTTP non JSON'),{code:'NON_JSON_PROVIDER_RESPONSE',diagnostics});
 const choice=j?.choices?.[0],message=choice?.message;
 const extractText=value=>{
  if(typeof value==='string')return value;
  if(Array.isArray(value))return value.map(part=>typeof part==='string'?part:extractText(part?.text??part?.content??part?.summary??'')).filter(Boolean).join('\n');
  if(value&&typeof value==='object')return extractText(value.text??value.content??value.summary??'');
  return '';
 };
 const content=extractText(message?.content)||extractText(choice?.text)||extractText(j?.output_text)||extractText(j?.output);
 const reasoning=[extractText(message?.reasoning),extractText(message?.reasoning_details),extractText(message?.analysis),extractText(j?.reasoning),extractText(j?.reasoning_details)].filter(Boolean).join('\n');
 const output=content.trim()?content:reasoning.trim();
 if(!output.trim())throw Object.assign(new Error(p.name+' réponse vide (finish_reason: '+String(choice?.finish_reason||'inconnu')+')'),{code:choice?.finish_reason==='length'?'OUTPUT_TRUNCATED':'EMPTY_PROVIDER_RESPONSE',diagnostics:{...diagnostics,finishReason:choice?.finish_reason||null,hasReasoning:Boolean(reasoning),choiceCount:Array.isArray(j?.choices)?j.choices.length:0,hasMessage:Boolean(message),contentLength:content.length,reasoningLength:reasoning.length}});
 try{return {...parseJson(output),_providerDiagnostics:{...diagnostics,contentSource:content.trim()?'content':'reasoning'}};}
 catch(e){throw Object.assign(new Error(p.name+' réponse non JSON exploitable'),{code:choice?.finish_reason==='length'?'OUTPUT_TRUNCATED':'INVALID_PROVIDER_JSON',diagnostics:{...diagnostics,finishReason:choice?.finish_reason||null,outputLength:output.length}});}
}

const base='Tu es une IA d’AUREVIA COPILOT. Réponds en français et en JSON valide. N’invente aucun cours, indicateur, niveau ni donnée absente. BUY, SELL ou WAIT sont les seules décisions. Les scores sur 100 mesurent la qualité de lecture/confluence, jamais une probabilité de gain.';
const dir=x=>['BUY','SELL','WAIT'].includes(String(x?.decision||'').toUpperCase())?String(x.decision).toUpperCase():'WAIT';
const arr=x=>Array.isArray(x)?x.slice(0,10).map(v=>clean(v,240)).filter(Boolean):[];
export function selectCorrespondingCandles(parentCandles,childCandles){
 if(!Array.isArray(parentCandles)||!Array.isArray(childCandles)||!childCandles.length)return [];
 const stamp=c=>{const raw=c?.t??c?.time;return typeof raw==='number'?(raw>1e12?raw:raw*1000):Date.parse(raw||'');};
 const start=stamp(childCandles[0]),end=stamp(childCandles.at(-1));
 if(!Number.isFinite(start)||!Number.isFinite(end)||end<start)return [];
 return parentCandles.filter(c=>{const t=stamp(c);return Number.isFinite(t)&&t>=start&&t<=end;});
}
export async function runAureviaCollaboration({messages}){
 const ps=Object.fromEntries(configuredAIProviders().map(p=>[p.id,p]));
 const order=[['H4','cloudflare'],['H1','groq'],['M30','openrouter'],['M15','cloudflare']];
 const raw=messages.find(m=>m.role==='user')?.content||'{}';let market={};try{market=JSON.parse(raw);}catch{}
 const frames=market.frames||{};
 const counts={H4:500,H1:500,M30:500,M15:500};
 for(const [tf] of order){
  const candles=frames[tf]?.candles;
  if(!Array.isArray(candles)||candles.length<30||candles.length>counts[tf])
   throw Object.assign(new Error(tf+' : historique OHLC absent ou hors limite.'),{code:'TIMEFRAME_HISTORY_INVALID',timeframe:tf,received:Array.isArray(candles)?candles.length:0,minimum:30,maximum:counts[tf]});
 }
 const reports={}; const providerStatus={};
 const collaborationStarted=Date.now();
 const COLLABORATION_BUDGET_MS=46000;
 const STAGE_TIMEOUTS={cloudflare:5500,groq:3500,openrouter:5500};
 const SYNTHESIS_TIMEOUT_MS=5500;
 const SYNTHESIS_FALLBACK_TIMEOUT_MS=3000;
 const compactFrame=(tf,candleOverride=null,includeDerived=true)=>{
  const f=frames[tf]||{},sourceCandles=Array.isArray(candleOverride)?candleOverride:f.candles;
  return {timeframe:tf,candleCount:sourceCandles.length,periodStart:sourceCandles[0]?.t||f.periodStart||null,periodEnd:sourceCandles.at(-1)?.t||f.periodEnd||null,
   candles:compactCandleHistory(sourceCandles,{precision:7,withTimestamps:true}),
   indicators:includeDerived?boundedValue(f.indicators,{maxDepth:4,arrayLimit:8,stringLimit:260}):null,
   structure:includeDerived?boundedValue(f.structure,{maxDepth:4,arrayLimit:8,stringLimit:260}):null,
   patterns:includeDerived?boundedValue(f.patterns,{maxDepth:3,arrayLimit:8,stringLimit:200}):[],
   fibonacci:includeDerived?boundedValue(f.fibonacci,{maxDepth:3,arrayLimit:6,stringLimit:180}):null,
   volumeProfile:includeDerived?boundedValue(f.volumeProfile,{maxDepth:3,arrayLimit:6,stringLimit:180}):null,
   lastClose:f.candles.at(-1)?.close??null};
 };
 const parentOf={H1:'H4',M30:'H1',M15:'M30'};
 const promptFor=(tf)=>`AUREVIA COPILOT — ${tf}. ${analystRolePrompt(tf)} Les données OHLC et indicateurs de ${tf} sont prioritaires. Pour H1/M30/M15, utilise aussi la fenêtre OHLC de l’unité supérieure jointe au payload : elle est extraite par timestamps pour correspondre à la période exacte de tes 500 bougies. Compare les structures sur cette période commune, sans utiliser les bougies supérieures hors fenêtre comme preuve de confirmation. Les rapports précédents sont des éléments à auditer, pas des vérités à recopier. Compare explicitement tes conclusions aux rapports reçus. N'affirme jamais avoir analysé une unité absente. Analyse uniquement les indicateurs réellement fournis. Retourne un rapport complet, autonome et vérifiable. JSON strict : {timeframe,decision,summary,marketReading,trend,trendStrength,structure,liquidity,keyLevels,indicators,scenarios:{buy,sell},selectedScenario,criticalBlockers:[],risks:[],agreements:[],disagreements:[],confidenceScore,reasoning}. Pour H4/H1/M30, ne prétends pas décider de l'entrée finale. Pour M15, BUY/SELL uniquement avec zone, entrée, SL, TP et invalidation défendables ; sinon WAIT. Score 0-100 qualitatif, jamais probabilité de gain.`;
 const FALLBACKS={H4:['groq','openrouter'],H1:['openrouter','cloudflare'],M30:['cloudflare','groq'],M15:['groq','openrouter']};
 const FALLBACK_TIMEOUT_MS=1500;
 const run=async(tf,id,prior)=>{
  const primary=ps[id];
  const fallbackIds=FALLBACKS[tf]||[];
  const candidates=[id,...fallbackIds].filter((candidate,index,array)=>ps[candidate]&&array.indexOf(candidate)===index);
  if(!primary){providerStatus[tf]={ok:false,provider:id,error:'Fournisseur principal non configuré'};}
  const framePayload=compactFrame(tf);
  // Keep the complete computed H1 structure and the full validated H1 candle window for Groq.
  const parentTf=parentOf[tf]||null;
  const correspondingParent=parentTf?selectCorrespondingCandles(frames[parentTf].candles,frames[tf].candles):[];
  if(parentTf&&correspondingParent.length<30)throw Object.assign(new Error(tf+' : fenêtre correspondante '+parentTf+' insuffisante.'),{code:'TIMEFRAME_ALIGNMENT_INCOMPLETE',timeframe:tf,parentTimeframe:parentTf,received:correspondingParent.length});
  const payload={instrument:market.instrument,timeframe:tf,history:framePayload,
   higherTimeframeReference:parentTf?compactFrame(parentTf,correspondingParent,false):null,
   alignment:parentTf?{childTimeframe:tf,parentTimeframe:parentTf,childPeriodStart:frames[tf].candles[0]?.t||frames[tf].periodStart,childPeriodEnd:frames[tf].candles.at(-1)?.t||frames[tf].periodEnd,matchingParentCandles:correspondingParent.length,method:'UTC candle-open timestamps within the child analysis window'}:null,
   previousReports:prior,macro:tf==='M15'?boundedValue(market.context?.macro,{maxDepth:3,arrayLimit:5,stringLimit:180}):undefined};
  const messagesForAI=[{role:'system',content:promptFor(tf,prior)},{role:'user',content:JSON.stringify(payload)}];
  const stageStarted=Date.now();
  const remaining=COLLABORATION_BUDGET_MS-(Date.now()-collaborationStarted);
  const stageIndex=order.findIndex(([stage])=>stage===tf);
  const laterAnalystBudget=order.slice(stageIndex+1).reduce((sum,[laterTf,laterId])=>sum+(STAGE_TIMEOUTS[laterId]||3300)+FALLBACK_TIMEOUT_MS*(FALLBACKS[laterTf]||[]).length,0);
  const reservedForLater=laterAnalystBudget+SYNTHESIS_TIMEOUT_MS+SYNTHESIS_FALLBACK_TIMEOUT_MS*2+900;
  const stageBudget=Math.min((STAGE_TIMEOUTS[id]||3300)+FALLBACK_TIMEOUT_MS*candidates.length,remaining-reservedForLater);
  if(stageBudget<900){providerStatus[tf]={ok:false,provider:primary?.name||id,error:'Budget global insuffisant avant cette étape',code:'BUDGET_EXHAUSTED',latencyMs:0,timeoutMs:0};return null;}
  const failures=[];
  for(let index=0;index<candidates.length;index++){
   const candidateId=candidates[index],candidate=ps[candidateId];
   const elapsed=Date.now()-stageStarted,available=stageBudget-elapsed;
   if(available<900)break;
   const isPrimary=candidateId===id;
    const timeoutMs=Math.min(isPrimary?(STAGE_TIMEOUTS[id]||3300):FALLBACK_TIMEOUT_MS,available-(candidates.length-index-1)*FALLBACK_TIMEOUT_MS);
   if(timeoutMs<700)continue;
   try{
    const result=await ask(candidate,messagesForAI,timeoutMs,{preserveSystem:true});
    const validated=validateAnalystReport(result,tf);
    const report={...validated,_providerDiagnostics:result._providerDiagnostics,timeframe:tf,provider:candidate.name,model:candidate.model,candleCount:frames[tf].candles.length,periodStart:frames[tf].periodStart||null,periodEnd:frames[tf].periodEnd||null,latencyMs:Date.now()-stageStarted,fallbackFrom:isPrimary?null:primary?.name||id};
    reports[tf]=report;
    providerStatus[tf]={ok:true,provider:candidate.name,model:candidate.model,latencyMs:report.latencyMs,fallbackFrom:isPrimary?null:primary?.name||id,primaryError:failures[0]?.error||null,fallbackAttempts:failures,usage:result._providerDiagnostics?.usage||null};
    return report;
   }catch(e){
    failures.push({provider:candidate.name,model:candidate.model,error:clean(e.message||'Erreur fournisseur',180),code:e.code||null,latencyMs:Date.now()-stageStarted,timeoutMs,diagnostics:e.diagnostics||e.networkDiagnostics||null});
    if(isPrimary)providerStatus[tf]={ok:false,provider:candidate.name,error:failures.at(-1).error,code:e.code||null,latencyMs:Date.now()-stageStarted,timeoutMs,diagnostics:e.diagnostics||e.networkDiagnostics||null,fallbackPending:candidates.length>1};
   }
  }
  providerStatus[tf]={ok:false,provider:primary?.name||id,error:failures.at(-1)?.error||'Aucun fournisseur de secours disponible',code:failures.at(-1)?.code||'FALLBACK_EXHAUSTED',latencyMs:Date.now()-stageStarted,fallbackAttempts:failures};
  return null;
 };
 const prior=[];
 for(const [tf,id] of order){
  const report=await run(tf,id,prior);
  if(!report){
   const missing={timeframe:tf,provider:id,error:providerStatus[tf]?.error||'Analyse indisponible'};
   const collaboration={mode:'SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_OPENROUTER_SYNTHESIS',providerOrder:['Cloudflare H4','Groq H1','OpenRouter M30','Cloudflare M15','OpenRouter synthèse finale'],timeframeReports:reports,providerStatus,complete:false,failedStage:missing};
   return {data:{decision:'WAIT',summary:'Analyse séquentielle incomplète : '+tf+' indisponible.',marketReading:'Aucune conclusion directionnelle finale sans les quatre rapports successifs.',buy:null,sell:null,risks:[missing.error],missingData:[tf],collaboration},provider:'AUREVIA · chaîne séquentielle',attempts:Object.values(providerStatus)};
  }
  prior.push({timeframe:tf,provider:report.provider,report});
 }
 const synthesisCandidates=[{id:'openrouter',provider:ps.openrouter},{id:'cloudflare',provider:ps.cloudflare},{id:'groq',provider:ps.groq}].filter(x=>x.provider);
 const finalPrompt=arbitrationPrompt()+' Réponds en JSON valide : {decision,summary,marketReading,noScenarioReason,watchDirectives:[{condition,expectedReaction,confirmation,invalidation}],buy,sell,risks:[],missingData:[],agreements:[],disagreements:[],criticalBlockers:[],riskLevel,veto,vetoReason,confidenceScore,synthesisReason}. Les scénarios BUY/SELL doivent respecter le format {direction,entryZone:{low,high},entry,stopLoss,takeProfits:[],orderType,triggerPrice,limitPrice,confirmationScore,scoreComponents:[{label,passed,weight,reasoning}],estimatedWinRate,probabilityRationale,reason,humanReasoning,activationConditions:[],entryTrigger,invalidation}.';
 const remainingForSynthesis=COLLABORATION_BUDGET_MS-(Date.now()-collaborationStarted);
 if(remainingForSynthesis<1200||!synthesisCandidates.length){
  const error=!synthesisCandidates.length?'Aucun arbitre final configuré':'Budget global de collaboration épuisé';
  const collaboration={mode:'SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_SYNTHESIS_FAILOVER',providerOrder:['Cloudflare H4','Groq H1','OpenRouter M30','Cloudflare M15','OpenRouter principal avec secours Cloudflare/Groq'],timeframeReports:reports,providerStatus,complete:false,failedStage:{timeframe:'SYNTHESIS',provider:'openrouter',error}};
  return {data:{decision:'WAIT',summary:'Synthèse finale impossible : '+error+'.',marketReading:'Aucune décision finale sans arbitrage validé.',buy:null,sell:null,risks:[error],missingData:['Synthèse finale'],collaboration},provider:'AUREVIA · synthèse suspendue'};
 }
 const synthesisStarted=Date.now(),synthesisFailures=[];
 const finalMessages=[{role:'system',content:finalPrompt},{role:'user',content:JSON.stringify({instrument:market.instrument,decisionTimeframe:'M15',period:market.period||null,timeframeReports:reports,macro:boundedValue(market.context?.macro,{maxDepth:3,arrayLimit:5,stringLimit:180})})}];
 let finalReport=null,finalProvider=null,validatedFinal=null;
 for(let index=0;index<synthesisCandidates.length;index++){
  const candidate=synthesisCandidates[index],elapsed=Date.now()-synthesisStarted,available=remainingForSynthesis-elapsed;
  if(available<900)break;
  const timeoutMs=Math.min(index===0?SYNTHESIS_TIMEOUT_MS:SYNTHESIS_FALLBACK_TIMEOUT_MS,available-(synthesisCandidates.length-index-1)*700);
  if(timeoutMs<700)continue;
  try{
   finalReport=await ask(candidate.provider,finalMessages,timeoutMs,{preserveSystem:true});
   validatedFinal=validateFinalSynthesis(finalReport);
   finalProvider=candidate;
   break;
  }catch(e){
   synthesisFailures.push({provider:candidate.provider.name,error:clean(e.message||'Erreur de synthèse',220),code:e.code||'SYNTHESIS_FAILED',timeoutMs,diagnostics:e.diagnostics||e.networkDiagnostics||null});
  }
 }
 if(!finalProvider||!validatedFinal){
  const primaryFailure=synthesisFailures[0]||{error:'Aucun arbitre final n’a répondu',code:'SYNTHESIS_UNAVAILABLE'};
  providerStatus.SYNTHESIS={ok:false,provider:'OpenRouter',error:primaryFailure.error,code:primaryFailure.code,fallbackAttempts:synthesisFailures};
  const collaboration={mode:'SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_SYNTHESIS_FAILOVER',providerOrder:['Cloudflare H4','Groq H1','OpenRouter M30','Cloudflare M15','OpenRouter principal avec secours Cloudflare/Groq'],timeframeReports:reports,providerStatus,complete:false,failedStage:{timeframe:'SYNTHESIS',provider:'OpenRouter + secours',error:primaryFailure.error}};
  return {data:{decision:'WAIT',summary:'Les quatre analyses sont disponibles, mais aucun arbitre final n’a produit une synthèse valide.',marketReading:'Aucune décision directionnelle ne sera publiée sans synthèse contrôlée.',buy:null,sell:null,risks:synthesisFailures.map(x=>x.error),missingData:['Synthèse finale valide'],collaboration},provider:'AUREVIA · synthèse suspendue'};
 }
 finalReport=validatedFinal;
 providerStatus.SYNTHESIS={ok:true,provider:finalProvider.provider.name,model:finalProvider.provider.model,latencyMs:Date.now()-synthesisStarted,fallbackFrom:finalProvider.id==='openrouter'?null:'OpenRouter',primaryError:synthesisFailures[0]?.error||null,fallbackAttempts:synthesisFailures,usage:finalReport._providerDiagnostics?.usage||null};
 const finalDecision=String(finalReport.decision).toUpperCase();
 const finalSummary=String(finalReport.summary||'').trim();
 if(!['BUY','SELL','WAIT'].includes(finalDecision)||!finalSummary){
  providerStatus.SYNTHESIS={ok:false,provider:finalProvider.provider.name,error:'Rapport d’arbitrage incomplet ou décision invalide',code:'INVALID_FINAL_SYNTHESIS'};
  const collaboration={mode:'SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_SYNTHESIS_FAILOVER',providerOrder:['Cloudflare H4','Groq H1','OpenRouter M30','Cloudflare M15','OpenRouter principal avec secours Cloudflare/Groq'],timeframeReports:reports,providerStatus,complete:false,failedStage:{timeframe:'SYNTHESIS',provider:finalProvider.provider.name,error:providerStatus.SYNTHESIS.error}};
  return {data:{decision:'WAIT',summary:'La synthèse finale ne respecte pas le contrat. Analyse suspendue.',marketReading:'Aucune décision directionnelle publiée sur un rapport final incomplet.',buy:null,sell:null,risks:[providerStatus.SYNTHESIS.error],missingData:['Synthèse finale valide'],collaboration},provider:'AUREVIA · synthèse suspendue'};
 }
 const veto=finalReport.veto===true||finalReport.riskLevel==='CRITICAL';
 const decision=veto?'WAIT':dir(finalReport);
 const collaboration={mode:'SEQUENTIAL_MULTI_TIMEFRAME_WITH_FINAL_SYNTHESIS_FAILOVER',providerOrder:['Cloudflare H4','Groq H1','OpenRouter M30','Cloudflare M15','OpenRouter principal avec secours Cloudflare/Groq'],timeframeReports:reports,providerStatus,complete:true,finalSynthesizer:finalProvider.provider.name,finalSynthesizerFallbackFrom:finalProvider.id==='openrouter'?null:'OpenRouter',decisionAfterSynthesis:decision,decisionBeforeVeto:dir(finalReport),veto,vetoReason:clean(finalReport.vetoReason||'',500),synthesisReason:clean(finalReport.synthesisReason||finalReport.summary||'',1400),agreements:arr(finalReport.agreements),disagreements:arr(finalReport.disagreements),criticalBlockers:arr(finalReport.criticalBlockers),confidenceScore:clamp(finalReport.confidenceScore)};
 // A critical veto must suppress every actionable candidate, not only change the headline decision.
 const publishableReport=veto?{...finalReport,buy:null,sell:null}:{...finalReport};
 return {data:{...publishableReport,decision,collaboration},provider:finalProvider.id==='openrouter'?'AUREVIA · OpenRouter synthèse finale':'AUREVIA · synthèse de secours ('+finalProvider.provider.name+')',model:finalProvider.provider.model,attempts:[]};
}

export function validateM5History(candles,nowMs=Date.now()){
 if(!Array.isArray(candles)||candles.length<35)return {valid:false,code:'M5_HISTORY_INCOMPLETE',reason:'Historique M5 insuffisant : 35 bougies clôturées sont nécessaires.'};
 const parseTime=value=>{
  if(typeof value==='number'&&Number.isFinite(value))return value>1e12?value:value*1000;
  const parsed=Date.parse(value);
  return Number.isFinite(parsed)?parsed:NaN;
 };
 let previous=-Infinity;
 for(const candle of candles){
  const time=parseTime(candle?.time??candle?.t);
  const values=[candle?.open??candle?.o,candle?.high??candle?.h,candle?.low??candle?.l,candle?.close??candle?.c].map(Number);
  const [open,high,low,close]=values;
  if(!Number.isFinite(time)||time<=previous||values.some(v=>!Number.isFinite(v))||low<=0||high<Math.max(open,close)||low>Math.min(open,close))
   return {valid:false,code:'M5_CANDLE_INVALID',reason:'Historique M5 invalide : bougie OHLC ou horodatage incorrect.'};
  previous=time;
 }
 const lastOpen=parseTime(candles.at(-1)?.time??candles.at(-1)?.t);
 const lastClose=lastOpen+5*60000;
 const age=nowMs-lastClose;
 if(age< -5*60000||age>12.5*60000)
  return {valid:false,code:'M5_HISTORY_STALE',reason:'Historique M5 périmé : actualise les cotations avant de confirmer une entrée.'};
 return {valid:true,lastCandleAt:new Date(lastClose).toISOString(),ageMs:age};
}

export async function runAureviaM5Confirmation({scenario, candles, indicators, structure}) {
 const ps=Object.fromEntries(configuredAIProviders().map(p=>[p.id,p]));
 const groq=ps.groq,openrouter=ps.openrouter,cloudflare=ps.cloudflare;
 if(!groq||!openrouter||!cloudflare) return {confirmed:false,score:0,reason:'Analyse M5 suspendue : les trois IA (Groq, OpenRouter et Cloudflare) doivent être disponibles.',providerStatus:{groq:Boolean(groq),openrouter:Boolean(openrouter),cloudflare:Boolean(cloudflare)}};
 const historyCheck=validateM5History(candles);
 if(!historyCheck.valid)return {confirmed:false,score:0,reason:historyCheck.reason,code:historyCheck.code};
 const market={scenario,candles:candles.slice(-40),indicators,structure};
 const m5Base='Tu es une IA d’AUREVIA COPILOT. Réponds en français et en JSON valide. Pour cette analyse M5, CONFIRM et WAIT sont les seules décisions autorisées. Les scores sur 100 mesurent la qualité de confluence, jamais une probabilité de gain. N’invente aucun cours, indicateur ni niveau absent.';
 const system=m5Base+' Tu es l’analyste principal M5 d’AUREVIA. Tu analyses uniquement les bougies M5 clôturées fournies et le scénario M15 déjà défini. Ne modifies jamais le sens du scénario. Tu dois déterminer si une entrée raisonnable existe maintenant. Propose un prix d’entrée précis, ou WAIT si aucune entrée raisonnable. Le prix doit être appuyé par la structure, une zone de retest, une liquidité reprise ou une impulsion; ne recopie pas simplement la clôture de la dernière bougie. Ne propose jamais un prix hors de la zone M15 ou au-delà du SL/TP1. JSON: {decision:"CONFIRM|WAIT",entryPrice:null|number,entryZoneLow:null|number,entryZoneHigh:null|number,score:0-100,reasoning,structureEvidence:[],liquidityEvidence:[],riskNotes:[],invalidation}.';
 let lead,review,audit;
 try { lead=await ask(groq,[{role:'system',content:system},{role:'user',content:JSON.stringify(market)}],6500); }
 catch(e){return {confirmed:false,score:0,reason:'Groq indisponible : aucune entrée M5 proposée. '+clean(e.message,160)};}
 const criticSystem=m5Base+' Tu es l’analyste contradicteur M5. Réévalue indépendamment le prix d’entrée proposé par Groq à partir des mêmes bougies et du scénario M15. Ne valide pas par complaisance. Réponds WAIT si le prix est trop tardif, hors zone, non justifié ou incohérent avec SL/TP1. JSON: {decision:"CONFIRM|WAIT",entryPrice:null|number,score:0-100,verdict:"CONFIRME|CONTESTE",reasoning,criticalBlockers:[]}.';
 const controlSystem=m5Base+' Tu es le contrôleur indépendant M5. Vérifie indépendamment la sécurité du même prix proposé par Groq, la cohérence BUY/SELL, la zone M15, le SL, TP1, la fraîcheur des bougies et les risques de poursuite tardive. Tu disposes d’un veto. Ne te fie pas à une autre IA. JSON: {decision:"CONFIRM|WAIT",veto:false,vetoReason,score:0-100,reasoning,criticalBlockers:[]}.';
 const [reviewResult,auditResult]=await Promise.allSettled([
  ask(openrouter,[{role:'system',content:criticSystem},{role:'user',content:JSON.stringify({market,primaryProposal:lead})}],6500),
  ask(cloudflare,[{role:'system',content:controlSystem},{role:'user',content:JSON.stringify({market,primaryProposal:lead})}],6500)
 ]);
 if(reviewResult.status!=='fulfilled')return {confirmed:false,score:0,reason:'OpenRouter indisponible : contre-analyse M5 incomplète. '+clean(reviewResult.reason?.message||reviewResult.reason,160)};
 if(auditResult.status!=='fulfilled')return {confirmed:false,score:0,reason:'Cloudflare indisponible : contrôle de risque M5 incomplet. '+clean(auditResult.reason?.message||auditResult.reason,160)};
 review=reviewResult.value;audit=auditResult.value;
 const result=validateM5AIConsensus({scenario,lead,review,audit,atr:indicators?.atr14});
 return {...result,lastCandleAt:historyCheck.lastCandleAt,historyAgeMs:historyCheck.ageMs,providers:{groq:groq.name,openrouter:openrouter.name,cloudflare:cloudflare.name},proposal:lead,review,audit};
}
