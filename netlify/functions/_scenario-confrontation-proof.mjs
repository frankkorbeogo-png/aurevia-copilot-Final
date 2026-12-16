import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';

const ANALYSIS_TTL_MS=5*60*1000;
const PROOF_TTL_MS=15*60*1000;
const secret=()=>{const dedicated=String(process.env.AUREVIA_SCENARIO_PROOF_SECRET||'').trim();if(dedicated)return dedicated;const master=String(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();return master?createHmac('sha256',master).update('AUREVIA_SCENARIO_PROOF_SIGNING_KEY_V2').digest('hex'):'';};
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const signature=value=>createHmac('sha256',secret()).update(value).digest('base64url');
const numeric=value=>value===null||value===undefined||value===''?null:Number.isFinite(Number(value))?Number(value):null;

export function buildScenarioAnalysisFingerprint(candidate={}){
 return JSON.stringify({
  entry:numeric(candidate.entry),
  entryZoneLow:numeric(candidate.entryZoneLow),
  entryZoneHigh:numeric(candidate.entryZoneHigh),
  stopLoss:numeric(candidate.stopLoss),
  takeProfits:Array.isArray(candidate.takeProfits)?candidate.takeProfits.map(numeric):[],
  pendingOrderType:candidate.pendingOrderType??null,
  triggerPrice:numeric(candidate.triggerPrice),
  limitPrice:numeric(candidate.limitPrice)
 });
}

function signPayload(payload){
 if(!secret())throw new Error('Secret serveur indisponible pour signer l’analyse.');
 const encoded=encode(payload);
 return encoded+'.'+signature(encoded);
}
function readPayload(token,kind,ttl,now=Date.now()){
 const parts=String(token||'').split('.');
 if(parts.length!==2||!secret())return {ok:false,reason:'missing_or_malformed'};
 const expected=Buffer.from(signature(parts[0])),supplied=Buffer.from(parts[1]);
 if(expected.length!==supplied.length||!timingSafeEqual(expected,supplied))return {ok:false,reason:'invalid_signature'};
 let payload;try{payload=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));}catch{return {ok:false,reason:'invalid_payload'};}
 if(payload?.kind!==kind||payload?.version!==2||!payload.userId||!payload.instrument)return {ok:false,reason:'invalid_payload'};
 if(!Number.isFinite(payload.issuedAt)||!Number.isFinite(payload.expiresAt)||payload.issuedAt>now+5000||payload.expiresAt<=now||payload.expiresAt-payload.issuedAt>ttl)return {ok:false,reason:'expired'};
 return {ok:true,payload};
}

export function signScenarioAnalysisAttestation({userId,instrument,candidates,now=Date.now()}){
 const candidateFingerprints={};
 for(const side of ['BUY','SELL']){
  const candidate=candidates?.[side.toLowerCase()];
  if(candidate?.status==='IDENTIFIED')candidateFingerprints[side]=buildScenarioAnalysisFingerprint(candidate);
 }
 if(!String(userId||'').trim()||!String(instrument||'').trim()||!Object.keys(candidateFingerprints).length)throw new Error('Aucun scénario serveur valide à attester.');
 return signPayload({kind:'analysis',version:2,userId:String(userId),instrument:String(instrument),candidateFingerprints,issuedAt:now,expiresAt:now+ANALYSIS_TTL_MS,nonce:randomUUID()});
}

export function verifyScenarioAnalysisAttestation(token,expected={},now=Date.now()){
 const checked=readPayload(token,'analysis',ANALYSIS_TTL_MS,now);if(!checked.ok)return checked;
 const p=checked.payload;
 if(String(p.userId)!==String(expected.userId)||String(p.instrument)!==String(expected.instrument))return {ok:false,reason:'context_mismatch'};
 const fingerprint=p.candidateFingerprints?.[expected.direction];
 if(!fingerprint||fingerprint!==buildScenarioAnalysisFingerprint(expected.candidate))return {ok:false,reason:'analysis_mismatch'};
 return {ok:true,payload:p};
}

export function signScenarioConfrontationProof({userId,instrument,direction,zoneLow,zoneHigh,candidate,analysisNonce,now=Date.now()}){
 const payload={
  kind:'confrontation',version:2,userId:String(userId),instrument:String(instrument),direction:String(direction),
  zoneLow:numeric(zoneLow),zoneHigh:numeric(zoneHigh),
  analysisFingerprint:buildScenarioAnalysisFingerprint(candidate),
  candidate:{
   entry:numeric(candidate?.entry),entryZoneLow:numeric(candidate?.entryZoneLow),entryZoneHigh:numeric(candidate?.entryZoneHigh),
   stopLoss:numeric(candidate?.stopLoss),
   takeProfits:Array.isArray(candidate?.takeProfits)?candidate.takeProfits.map(numeric):[],
   pendingOrderType:candidate?.pendingOrderType??null,
   triggerPrice:numeric(candidate?.triggerPrice),limitPrice:numeric(candidate?.limitPrice)
  },
  analysisNonce:String(analysisNonce||''),issuedAt:now,expiresAt:now+PROOF_TTL_MS,nonce:randomUUID()
 };
 if(!payload.userId||!payload.instrument||!['BUY','SELL'].includes(payload.direction)||!payload.analysisNonce||
    payload.zoneLow===null||payload.zoneHigh===null||payload.zoneLow<=0||payload.zoneHigh<payload.zoneLow||
    payload.candidate.entry===null||payload.candidate.entryZoneLow!==payload.zoneLow||payload.candidate.entryZoneHigh!==payload.zoneHigh||
    payload.candidate.stopLoss===null||!payload.candidate.takeProfits.length||payload.candidate.takeProfits.some(v=>v===null)){
  throw new Error('Données insuffisantes ou zones non conformes à l’analyse serveur.');
 }
 return signPayload(payload);
}

export function verifyScenarioConfrontationProof(token,expected={},now=Date.now()){
 const checked=readPayload(token,'confrontation',PROOF_TTL_MS,now);if(!checked.ok)return checked;
 const p=checked.payload,same=(a,b)=>String(a??'')===String(b??'');
 if(!same(p.userId,expected.userId)||!same(p.instrument,expected.instrument)||!same(p.direction,expected.direction))return {ok:false,reason:'context_mismatch'};
 if(numeric(p.zoneLow)!==numeric(expected.zoneLow)||numeric(p.zoneHigh)!==numeric(expected.zoneHigh))return {ok:false,reason:'zone_mismatch'};
 if(expected.candidate&&p.analysisFingerprint!==buildScenarioAnalysisFingerprint(expected.candidate))return {ok:false,reason:'levels_mismatch'};
 if(!p.analysisNonce||!p.nonce)return {ok:false,reason:'nonce_missing'};
 return {ok:true,payload:p};
}
