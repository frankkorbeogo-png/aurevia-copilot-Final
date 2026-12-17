import test from 'node:test';
import assert from 'node:assert/strict';
import {validateM5AIConsensus} from '../m5-entry-validation.js';

const scenario={direction:'BUY',entryZoneLow:200,entryZoneHigh:210,stopLoss:195,takeProfits:[220,230]};
const lead={decision:'CONFIRM',entryPrice:205,entryZoneLow:204,entryZoneHigh:206,score:82,reasoning:'Retest confirmé.'};
const review={decision:'CONFIRM',verdict:'CONFIRME',entryPrice:205.2,score:78,criticalBlockers:[],reasoning:'Prix corroboré.'};
const audit={decision:'CONFIRM',veto:false,score:80,criticalBlockers:[],reasoning:'Risque acceptable.'};

test('M5 accepte uniquement un consensus cohérent des trois IA',()=>{
 const result=validateM5AIConsensus({scenario,lead,review,audit,atr:2});
 assert.equal(result.confirmed,true);
 assert.equal(result.entryReference,205);
 assert.equal(result.components.length,3);
});

test('M5 refuse un désaccord de prix entre Groq et OpenRouter',()=>{
 const result=validateM5AIConsensus({scenario,lead,review:{...review,entryPrice:208},audit,atr:2});
 assert.equal(result.confirmed,false);
 assert.equal(result.entryReference,null);
});

test('M5 refuse un prix hors de la zone M15 ou incohérent avec SL/TP1',()=>{
 const outside=validateM5AIConsensus({scenario,lead:{...lead,entryPrice:211,entryZoneLow:210,entryZoneHigh:212},review,audit,atr:2});
 assert.equal(outside.confirmed,false);
 const beyondTarget=validateM5AIConsensus({scenario:{...scenario,takeProfits:[206,230]},lead:{...lead,entryPrice:207,entryZoneLow:206.5,entryZoneHigh:207.5},review:{...review,entryPrice:207.1},audit,atr:2});
 assert.equal(beyondTarget.confirmed,false);
});

test('M5 refuse un contrôle Cloudflare sans veto explicitement levé',()=>{
 const result=validateM5AIConsensus({scenario,lead,review,audit:{...audit,veto:undefined},atr:2});
 assert.equal(result.confirmed,false);
});

test('M5 ne traite pas une chaîne criticalBlockers comme une liste de caractères',()=>{
 const result=validateM5AIConsensus({scenario,lead,review:{...review,criticalBlockers:'aucun'},audit,atr:2});
 assert.equal(result.confirmed,false);
});
