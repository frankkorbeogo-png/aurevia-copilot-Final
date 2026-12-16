import {calculateIndicators} from './indicators.js';
import {detectMarketStructure} from './structure.js';
import {detectCandlestickPatterns,detectChartPatterns} from './patterns.js';
import {calculateFixedRangeVolumeProfile} from './volume-profile.js';
import {calculateFibonacciRetracements} from './fibonacci.js';
import {getAnalysisAccessToken} from './auth.js';
import {getMarketStatus} from './market-hours.js';
import {MARKET_INSTRUMENTS} from './market-catalog.js';
import {selectClosedMarketCandles} from './market-candle-validation.js';
import {buildMacroContextForAI} from './macro-context-forwarding.js';
import {isMarketFetchFresh} from './market-fetch-freshness.js';
const SYMBOLS=Object.fromEntries(Object.entries(MARKET_INSTRUMENTS).map(([id,item])=>[id,item.provider]));
// Analyse séquentielle H4 → H1 → M30 → M15 ; M5 confirme l'entrée après mitigation.
const FRAMES={H4:'4h',H1:'1h',M30:'30min',M15:'15min'};
const FRAME_MINUTES={H4:240,H1:60,M30:30,M15:15,M5:5};
let latest={message:'En attente',tableMessage:'Sélectionnez un instrument pour commencer.',signalReason:'Aucune conclusion avant validation des données.'};
const inFlight=new Map();
const retryAfter=new Map();
const ANALYSIS_COOLDOWN_MS=60000;
export function getAnalysisState(){return latest;}
export function formatProviderDiagnostics(providerDiagnostics){
 const attempts=Array.isArray(providerDiagnostics?.attempts)?providerDiagnostics.attempts:[];
 if(!attempts.length)return '';
 const lines=attempts.map(a=>{const name=a.provider||a.stage||'fournisseur';const status=a.status||'INCONNU';const code=a.code||'—';const elapsedMs=a.elapsedMs==null?null:(Number.isFinite(Number(a.elapsedMs))?Number(a.elapsedMs):null);const issue=a.issue?` · ${String(a.issue).slice(0,220)}`:'';return `AUREVIA : ${name} · ${status} · ${code} · ${elapsedMs===null?'—':elapsedMs+' ms'}${issue}`;});
 return `Diagnostic fournisseurs\n${lines.join('\n')}`;
}
export function parseProviderTime(value,zone){
 const raw=String(value||'').trim();if(!raw)return NaN;
 // Les horodatages ISO avec Z ou offset sont déjà absolus.
 if(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)){const parsed=Date.parse(raw);return Number.isFinite(parsed)?parsed:NaN;}
 const match=raw.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?$/);if(!match)return NaN;
 const [y,mo,d,h,mi,se]=match.slice(1).map(Number);const utc=Date.UTC(y,mo-1,d,h,mi,se);
 // Sans fuseau explicite, refuser de supposer que l'heure fournisseur est UTC.
 if(!zone)return NaN;
 if(zone==='UTC'||zone==='Etc/UTC'||zone==='GMT')return utc;
 try{const parts=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date(utc));const got=Object.fromEntries(parts.map(p=>[p.type,Number(p.value)]));const represented=Date.UTC(got.year,got.month-1,got.day,got.hour,got.minute,got.second);return utc-(represented-utc);}catch{return NaN;}
}
function isFresh(candles,zone,intervalMinutes){const last=candles.at(-1),stamp=parseProviderTime(last?.time,zone);if(!Number.isFinite(stamp))return false;const age=Date.now()-(stamp+intervalMinutes*60000);return age>=0&&age<=intervalMinutes*1.5*60000;}
async function fetchMacroContext(instrument){try{const token=await getAnalysisAccessToken();if(!token)return {configured:false,notice:'Connexion requise pour les données macro.'};const r=await fetch(`/api/macro-context?instrument=${encodeURIComponent(instrument)}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});if(!r.ok)return {configured:false,notice:'Flux macro indisponible.'};return await r.json();}catch{return {configured:false,notice:'Flux macro indisponible.'};}}

async function requestAureviaAnalysis(symbol,frames,context){
 const token=await getAnalysisAccessToken();if(!token)throw new Error('Connexion requise pour solliciter le moteur IA.');
 const r=await fetch('/api/ai-analysis',{method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify({instrument:symbol,frames,context}),cache:'no-store',signal:AbortSignal.timeout(55000)});
 const d=await r.json().catch(()=>({}));
 if(!r.ok){const error=new Error(d.error||`Moteur IA indisponible (HTTP ${r.status}).`);error.code=d.code||'AI_ERROR';error.providerDiagnostics=d.providerDiagnostics||null;throw error;}
 return d;
}
async function fetchFrame(symbol,interval,outputsize){
 if(!Number.isInteger(outputsize)||outputsize<30||outputsize>500)throw new Error('Taille d’historique invalide : fournir explicitement entre 30 et 500 bougies.');
 const token=await getAnalysisAccessToken();if(!token)throw new Error('Session AUREVIA requise pour accéder aux données de marché.');
 const url=`/api/market-data?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(interval)}&outputsize=${outputsize}`;
 const r=await fetch(url,{headers:{authorization:`Bearer ${token}`},cache:'no-store',signal:AbortSignal.timeout(12000)});
 const data=await r.json().catch(()=>({}));
 if(r.status===429){retryAfter.set(symbol,Date.now()+ANALYSIS_COOLDOWN_MS);const limited=new Error(data.error||'Limite de requêtes atteinte. Réessayez dans une minute.');limited.code='MARKET_RATE_LIMIT';limited.retryAfterSeconds=Number(data.retryAfterSeconds)||60;throw limited;}
 if(!r.ok)throw new Error(data.error||`Flux de marché indisponible (HTTP ${r.status}).`);
 if(data.providerCode==='TWELVEDATA_QUOTA'||data.code==='TWELVEDATA_QUOTA')retryAfter.set(symbol,Date.now()+ANALYSIS_COOLDOWN_MS);
 if(data.stale===true)throw new Error(`Cache OHLC périmé (${data.staleAgeSeconds??'?'} s) : données interdites pour l’analyse.`);
 if(!isMarketFetchFresh(data.fetchedAt,interval,Date.now()))throw new Error('Horodatage de récupération OHLC absent, futur ou trop ancien.');
 if(!Array.isArray(data.candles)||data.candles.length<30)throw new Error('Historique OHLC insuffisant ou invalide.');
 const minutes=({'15min':15,'30min':30,'1h':60,'4h':240})[interval];
 const closed=selectClosedMarketCandles(data.candles,data.timezone||'UTC',minutes,Date.now());
 if(!closed.ok)throw new Error(closed.reason);
 const selected=closed.candles.slice(-outputsize);
 if(selected.length<30)throw new Error(`Historique ${interval} insuffisant : ${selected.length} bougies.`);
 return {...data,candles:selected,excludedUnclosedCandles:closed.excludedUnclosed,trimmedExcessCandles:closed.candles.length-selected.length};
}
export async function loadInstrumentAnalysis(symbol){
 const marketStatus=getMarketStatus(symbol);
 if(!marketStatus.tradable){latest={message:'Marché fermé',tableMessage:'Analyse indisponible pendant la fermeture du marché.',signalReason:`MARCHÉ FERMÉ — ${marketStatus.reason} Réouverture selon l’horaire de référence : ${marketStatus.schedule}.`,decision:'CLOSED',marketStatus,probability:null,score:null,scenarios:{buy:null,sell:null}};return null;}
 const pending=inFlight.get(symbol);if(pending)return pending;
 const retryAt=retryAfter.get(symbol)||0;if(Date.now()<retryAt){latest={...latest,message:'Temporisation du fournisseur',signalReason:`WAIT : trop de requêtes récentes. Nouvelle tentative possible dans ${Math.ceil((retryAt-Date.now())/1000)} s.`};return null;}
 const task=runInstrumentAnalysis(symbol);inFlight.set(symbol,task);try{return await task;}finally{inFlight.delete(symbol);}
}
async function runInstrumentAnalysis(symbol){
 const pair=SYMBOLS[symbol];
 if(!pair){latest={message:'Instrument non pris en charge',signalReason:'WAIT : historique OHLC indisponible.',decision:'WAIT',probability:null,score:null};return null;}
 try{
  const specs={H4:{interval:'4h',count:42},H1:{interval:'1h',count:168},M30:{interval:'30min',count:336},M15:{interval:'15min',count:500}};
  const entries=Object.entries(specs);
  const settled=await Promise.allSettled(entries.map(async([tf,s])=>[tf,await fetchFrame(pair,s.interval,s.count)]));
  const frames={},unavailable=[];
  settled.forEach((item,index)=>{const tf=entries[index][0];if(item.status==='fulfilled')frames[item.value[0]]=item.value[1];else unavailable.push({tf,error:item.reason?.message||'Données indisponibles'});});
  if(unavailable.length){
   latest={message:'Historique multi-unités incomplet',tableMessage:'Les quatre unités sont nécessaires au pipeline séquentiel.',signalReason:`WAIT — analyses suspendues : ${unavailable.map(x=>x.tf+': '+x.error).join(' ; ')}.`,decision:'WAIT',probability:null,score:null,unavailableFrames:unavailable,frames};
   return null;
  }
  const stale=Object.entries(frames).filter(([tf,d])=>!isFresh(d.candles,d.timezone,FRAME_MINUTES[tf])).map(([tf])=>tf);
  if(stale.length){latest={message:'Données multi-unités périmées',signalReason:`WAIT — bougies trop anciennes : ${stale.join(', ')}.`,decision:'WAIT',probability:null,score:null,staleFrames:stale,frames};return null;}
  // Fenêtre commune : jusqu’aux 500 dernières bougies M15 clôturées, avec une marge H4 suffisante.
  // Les quatre unités sont coupées au timestamp de la première de ces bougies.
  const COMMON_M15_WINDOW=500;
  const m15=frames.M15.candles.slice(-COMMON_M15_WINDOW);
  if(m15.length<250)throw new Error(`Historique M15 insuffisant : ${m15.length}/250 bougies clôturées minimum. L’analyse est suspendue.`);
  frames.M15.candles=m15;
  const startStamp=parseProviderTime(m15[0]?.time,frames.M15.timezone||'UTC');
  const endStamp=parseProviderTime(m15.at(-1)?.time,frames.M15.timezone||'UTC');
  if(!Number.isFinite(startStamp)||!Number.isFinite(endStamp))throw new Error('Fenêtre temporelle M15 non vérifiable.');
  for(const tf of Object.keys(specs)){
   const data=frames[tf],cut=data.candles.filter(c=>{const t=parseProviderTime(c.time,data.timezone||'UTC');return Number.isFinite(t)&&t>=startStamp&&t<=endStamp;});
   if(cut.length<30)throw new Error(`Fenêtre commune insuffisante en ${tf} (${cut.length} bougies).`);
   data.candles=cut;
  }
  const analyses={};
  for(const [tf,data] of Object.entries(frames)){
   const candles=data.candles,structure=detectMarketStructure(candles);
   analyses[tf]={indicators:calculateIndicators(candles),structure,patterns:[...detectCandlestickPatterns(candles),...detectChartPatterns(candles)],fibonacci:calculateFibonacciRetracements(structure.swings,structure.bias),volumeProfile:calculateFixedRangeVolumeProfile(candles),last:candles.at(-1)};
  }
  const macroContext=await fetchMacroContext(symbol);
  const aiFrames={};
  for(const tf of Object.keys(specs)){
   const data=frames[tf],a=analyses[tf];
   aiFrames[tf]={candles:data.candles,timezone:data.timezone||'UTC',periodStart:data.candles[0].time,periodEnd:data.candles.at(-1).time,indicators:a.indicators,structure:a.structure,patterns:a.patterns,volumeProfile:a.volumeProfile,fibonacci:a.fibonacci};
  }
  let aiResult=null,aiError=null,providerDiagnostics=null;
  try{aiResult=await requestAureviaAnalysis(symbol,aiFrames,{macro:buildMacroContextForAI(macroContext)});}catch(error){aiError=error.message||'Moteur IA indisponible';providerDiagnostics=error.providerDiagnostics||null;}
  providerDiagnostics=aiResult?.providerDiagnostics||providerDiagnostics;
  const primary=analyses.M15,scenarios=aiResult?.scenarios||{buy:null,sell:null};
  const best=aiResult?.decision==='BUY'?scenarios.buy:aiResult?.decision==='SELL'?scenarios.sell:null;
  const score=aiResult?(best?.score??best?.scoreComponents?.filter(x=>x.passed).reduce((a,x)=>a+(x.weight||0),0)??null):null;
  const rows=Object.entries(analyses).map(([tf,a])=>({tf,candles:frames[tf].candles.length,ema200:a.indicators.ema200,rsi14:a.indicators.rsi14,bias:a.structure.bias,breaks:a.structure.breaks.map(x=>x.type).join(', ')||'—'}));
  const decision={decision:aiResult?.decision||'WAIT',reason:aiResult?.summary||aiError||'Synthèse finale indisponible.',score,probability:best?.probability??null,collaboration:aiResult?.collaboration||null,scenarios,marketReading:aiResult?.marketReading||'',noScenarioReason:aiResult?.noScenarioReason||'',watchDirectives:aiResult?.watchDirectives||[],risks:aiResult?.risks||[]};
  const higherConflict=Boolean(best&&[analyses.H4,analyses.H1,analyses.M30].some(a=>!['range','indéterminé'].includes(a.structure.bias)&&a.structure.bias!==(best.side==='BUY'?'haussier':'baissier')));
  latest={collaboration:decision.collaboration,analysisAttestation:aiResult?.analysisAttestation||null,commonWindowM15Bars:COMMON_M15_WINDOW,providerDiagnostics,candleCountM15:aiResult?.candleCountM15??m15.length,candleHistoryTarget:aiResult?.candleHistoryTarget??500,candleHistoryComplete:aiResult?.candleHistoryComplete??m15.length===500,commonWindowM15Bars:aiResult?.commonWindowM15Bars??500,frameCandleCounts:Object.fromEntries(Object.entries(frames).map(([tf,d])=>[tf,d.candles.length])),period:{start:m15[0].time,end:m15.at(-1).time},message:aiError?'Échec de la synthèse IA':'Analyse AUREVIA · synthèse finale Cloudflare',analysisStatus:aiError?'AI_FAILED':'AI_COMPLETED',scoreSource:aiError?'none':'ai',tableMessage:'',rows,score,analysis:analyses,signalReason:`${decision.decision} : ${decision.reason}${aiError?' · '+aiError:''}`,decisionTimeframe:'M15',decision:decision.decision,decisionDetails:decision,scenarios,probability:best?.probability??null,marketReading:decision.marketReading,noScenarioReason:decision.noScenarioReason,watchDirectives:decision.watchDirectives,risks:decision.risks,higherConflict,frames,macroContext,unavailableFrames:[],staleFrames:[]};
  return {price:primary.last.close,status:aiError?'partiel':'reçu'};
 }catch(error){latest={message:'Erreur technique pendant l’analyse',tableMessage:'Les données n’ont pas pu être traitées.',signalReason:`WAIT — erreur technique : ${error.message||'erreur inconnue'}. Aucune entrée ne sera proposée sans données valides.`,decision:'WAIT',probability:null,score:null};return null;}
}
