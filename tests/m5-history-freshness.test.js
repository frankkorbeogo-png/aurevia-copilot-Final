import test from 'node:test';
import assert from 'node:assert/strict';
import {validateM5History} from '../netlify/functions/ai-collaboration.mjs';

function candles({now=Date.parse('2026-12-17T12:00:00.000Z'),lastAgeMs=60_000,count=35}={}){
 const lastOpen=now-lastAgeMs-5*60_000;
 return Array.from({length:count},(_,i)=>{
  const time=new Date(lastOpen-(count-1-i)*5*60_000).toISOString();
  return {time,open:100+i,high:102+i,low:99+i,close:101+i};
 });
}

test('M5 accepts 35 fresh, chronological and valid closed candles',()=>{
 const now=Date.parse('2026-12-17T12:00:00.000Z');
 const result=validateM5History(candles({now,lastAgeMs:60_000}),now);
 assert.equal(result.valid,true);
 assert.equal(result.lastCandleAt,'2026-12-17T11:59:00.000Z');
});

test('M5 rejects stale history before any AI confirmation',()=>{
 const now=Date.parse('2026-12-17T12:00:00.000Z');
 const result=validateM5History(candles({now,lastAgeMs:20*60_000}),now);
 assert.equal(result.valid,false);
 assert.equal(result.code,'M5_HISTORY_STALE');
});

test('M5 rejects unordered timestamps and malformed OHLC',()=>{
 const now=Date.parse('2026-12-17T12:00:00.000Z');
 const unordered=candles({now});
 unordered[10].time=unordered[9].time;
 assert.equal(validateM5History(unordered,now).code,'M5_CANDLE_INVALID');
 const malformed=candles({now});
 malformed[12].high=malformed[12].low-1;
 assert.equal(validateM5History(malformed,now).code,'M5_CANDLE_INVALID');
});

test('M5 accepts epoch timestamps in seconds and milliseconds',()=>{
 const now=Date.parse('2026-12-17T12:00:00.000Z');
 const source=candles({now,lastAgeMs:60_000});
 const seconds=source.map(c=>({...c,time:Date.parse(c.time)/1000}));
 const millis=source.map(c=>({...c,time:Date.parse(c.time)}));
 assert.equal(validateM5History(seconds,now).valid,true);
 assert.equal(validateM5History(millis,now).valid,true);
});
