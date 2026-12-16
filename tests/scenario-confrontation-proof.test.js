import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {signScenarioConfrontationProof,verifyScenarioConfrontationProof} from '../netlify/functions/_scenario-confrontation-proof.mjs';

const candidate={entry:100,entryZoneLow:99,entryZoneHigh:101,stopLoss:95,takeProfits:[110,120],pendingOrderType:'BUY LIMIT',triggerPrice:99,limitPrice:98};
const context={userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:'99',zoneHigh:'101',candidate};

test('la preuve de confrontation est signée et liée au compte, à l’instrument, au sens et à la zone',()=>{
 const old=process.env.SUPABASE_SERVICE_ROLE_KEY;process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-secret';
 try{
  const proof=signScenarioConfrontationProof({...context,analysisNonce:'analysis-nonce-1',now:100000});
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).ok,true);
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'other-user',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).reason,'context_mismatch');
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:98,zoneHigh:101},100001).reason,'zone_mismatch');
 }finally{if(old===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=old;}
});

test('la preuve expire après quinze minutes et ne peut pas être modifiée',()=>{
 const old=process.env.SUPABASE_SERVICE_ROLE_KEY;process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-secret';
 try{
  const proof=signScenarioConfrontationProof({...context,analysisNonce:'analysis-nonce-2',now:100000});
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100000+15*60*1000).reason,'expired');
  const tampered=proof.slice(0,-1)+(proof.endsWith('a')?'b':'a');
  assert.equal(verifyScenarioConfrontationProof(tampered,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).reason,'invalid_signature');
 }finally{if(old===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=old;}
});

test('la migration protège les nonces et le scénario est annulé si la consommation échoue',async()=>{
 const sql=await readFile(new URL('../supabase/migrations/20261216190000_aurevia_single_use_server_attested_scenario_proofs.sql',import.meta.url),'utf8');
 const api=await readFile(new URL('../netlify/functions/scenario-api.mjs',import.meta.url),'utf8');
 const confrontation=await readFile(new URL('../netlify/functions/ai-confrontation.mjs',import.meta.url),'utf8');
 assert.match(sql,/enable row level security/i);
 assert.match(sql,/revoke all on public\.aurevia_scenario_confrontation_proofs from public, anon, authenticated/i);
 assert.match(sql,/on conflict\(nonce\) do nothing/i);
 assert.match(sql,/return v_inserted = 1/i);
 assert.match(sql,/grant execute on function public\.aurevia_consume_scenario_confrontation_proof[\s\S]*to service_role/i);
 assert.match(api,/rpc\/aurevia_consume_scenario_confrontation_proof/);
 assert.match(api,/if\(!consumed\)/);
 assert.match(api,/method:'DELETE'/);
 assert.match(api,/SCENARIO_CONFRONTATION_PROOF_REPLAYED/);
 assert.match(sql,/aurevia_scenario_analysis_attestations/);
 assert.match(sql,/on conflict\(nonce\) do nothing/);
 assert.match(sql,/aurevia_consume_scenario_analysis_attestation/);
 assert.match(sql,/grant execute on function public\.aurevia_consume_scenario_analysis_attestation[\s\S]*to service_role/i);
 assert.match(confrontation,/rpc\/aurevia_consume_scenario_analysis_attestation/);
 assert.match(confrontation,/await consumeAnalysisAttestation/);

});


test('la preuve est signée avant consommation de l’attestation afin de ne pas brûler un nonce si la signature échoue',async()=>{
 const confrontation=await readFile(new URL('../netlify/functions/ai-confrontation.mjs',import.meta.url),'utf8');
 assert.ok(confrontation.indexOf('const signedProof=signScenarioConfrontationProof')<confrontation.indexOf('await consumeAnalysisAttestation'));
 assert.match(confrontation,/providerIds:\['groq','zai','gemini'\]/);
 assert.match(confrontation,/independentProvider:result\.provider/);
});
