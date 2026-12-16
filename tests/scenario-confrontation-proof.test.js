import test from 'node:test';
import assert from 'node:assert/strict';
import {signScenarioConfrontationProof,verifyScenarioConfrontationProof} from '../netlify/functions/_scenario-confrontation-proof.mjs';

const candidate={entry:100,stopLoss:95,takeProfits:[110,120],pendingOrderType:'BUY LIMIT',triggerPrice:99,limitPrice:98};
const context={userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:'99',zoneHigh:'101',candidate};

test('la preuve de confrontation est signée et liée au compte, à l’instrument, au sens et à la zone',()=>{
 const old=process.env.SUPABASE_SERVICE_ROLE_KEY;process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-secret';
 try{
  const proof=signScenarioConfrontationProof({...context,now:100000});
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).ok,true);
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'other-user',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).reason,'context_mismatch');
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:98,zoneHigh:101},100001).reason,'zone_mismatch');
 }finally{if(old===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=old;}
});

test('la preuve expire après quinze minutes et ne peut pas être modifiée',()=>{
 const old=process.env.SUPABASE_SERVICE_ROLE_KEY;process.env.SUPABASE_SERVICE_ROLE_KEY='test-only-secret';
 try{
  const proof=signScenarioConfrontationProof({...context,now:100000});
  assert.equal(verifyScenarioConfrontationProof(proof,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100000+15*60*1000).reason,'expired');
  const tampered=proof.slice(0,-1)+(proof.endsWith('a')?'b':'a');
  assert.equal(verifyScenarioConfrontationProof(tampered,{userId:'user-1',instrument:'XAUUSD',direction:'BUY',zoneLow:99,zoneHigh:101},100001).reason,'invalid_signature');
 }finally{if(old===undefined)delete process.env.SUPABASE_SERVICE_ROLE_KEY;else process.env.SUPABASE_SERVICE_ROLE_KEY=old;}
});
