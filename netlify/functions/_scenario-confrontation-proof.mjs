import {createHmac,timingSafeEqual,randomUUID} from 'node:crypto';

const PROOF_TTL_MS=15*60*1000;
const secret=()=>String(process.env.SUPABASE_SERVICE_ROLE_KEY||'').trim();
const encode=value=>Buffer.from(JSON.stringify(value)).toString('base64url');
const signature=value=>createHmac('sha256',secret()).update(value).digest('base64url');
const numeric=value=>Number.isFinite(Number(value))?Number(value):null;

export function buildScenarioAnalysisFingerprint(candidate={}){
 return JSON.stringify({
  entry:candidate.entry??null,
  stopLoss:candidate.stopLoss??null,
  takeProfits:candidate.takeProfits||[],
  pendingOrderType:candidate.pendingOrderType??null,
  triggerPrice:candidate.triggerPrice??null,
  limitPrice:candidate.limitPrice??null
 });
}

export function signScenarioConfrontationProof({userId,instrument,direction,zoneLow,zoneHigh,candidate,now=Date.now()}){
 if(!secret())throw new Error('Secret serveur indisponible pour signer la confrontation.');
 const payload={
  version:1,userId:String(userId),instrument:String(instrument),direction:String(direction),
  zoneLow:numeric(zoneLow),zoneHigh:numeric(zoneHigh),
  analysisFingerprint:buildScenarioAnalysisFingerprint(candidate),
  candidate:{
   entry:numeric(candidate?.entry),stopLoss:numeric(candidate?.stopLoss),
   takeProfits:Array.isArray(candidate?.takeProfits)?candidate.takeProfits.map(numeric):[],
   pendingOrderType:candidate?.pendingOrderType??null,
   triggerPrice:numeric(candidate?.triggerPrice),limitPrice:numeric(candidate?.limitPrice)
  },
  issuedAt:now,expiresAt:now+PROOF_TTL_MS,nonce:randomUUID()
 };
 if(!payload.userId||!payload.instrument||!['BUY','SELL'].includes(payload.direction)||
    payload.zoneLow===null||payload.zoneHigh===null||payload.zoneLow<=0||payload.zoneHigh<payload.zoneLow||
    payload.candidate.entry===null||payload.candidate.stopLoss===null||
    !payload.candidate.takeProfits.length||payload.candidate.takeProfits.some(v=>v===null)){
  throw new Error('Données insuffisantes pour signer la confrontation.');
 }
 const encoded=encode(payload);
 return encoded+'.'+signature(encoded);
}

export function verifyScenarioConfrontationProof(token,expected={},now=Date.now()){
 const value=String(token||'');
 const parts=value.split('.');
 if(parts.length!==2||!secret())return {ok:false,reason:'missing_or_malformed'};
 const expectedSignature=Buffer.from(signature(parts[0]));
 const suppliedSignature=Buffer.from(parts[1]);
 if(expectedSignature.length!==suppliedSignature.length||!timingSafeEqual(expectedSignature,suppliedSignature))return {ok:false,reason:'invalid_signature'};
 let payload;
 try{payload=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));}catch{return {ok:false,reason:'invalid_payload'};}
 if(payload?.version!==1||!payload.userId||!payload.instrument||!['BUY','SELL'].includes(payload.direction))return {ok:false,reason:'invalid_payload'};
 if(!Number.isFinite(payload.issuedAt)||!Number.isFinite(payload.expiresAt)||payload.issuedAt>now+5000||payload.expiresAt<=now||payload.expiresAt-payload.issuedAt>PROOF_TTL_MS)return {ok:false,reason:'expired'};
 const same=(a,b)=>String(a??'')===String(b??'');
 if(!same(payload.userId,expected.userId)||!same(payload.instrument,expected.instrument)||!same(payload.direction,expected.direction))return {ok:false,reason:'context_mismatch'};
 if(numeric(payload.zoneLow)!==numeric(expected.zoneLow)||numeric(payload.zoneHigh)!==numeric(expected.zoneHigh))return {ok:false,reason:'zone_mismatch'};
 if(expected.candidate&&payload.analysisFingerprint!==buildScenarioAnalysisFingerprint(expected.candidate))return {ok:false,reason:'levels_mismatch'};
 return {ok:true,payload};
}
