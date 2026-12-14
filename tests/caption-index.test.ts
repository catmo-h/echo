import test from 'node:test';
import assert from 'node:assert/strict';
import {compileCaptionIndex,indexedCaptionAt} from '../src/core/captionIndex';
import {derivePlaybackBounds} from '../src/core/captionTiming';
import type {Caption} from '../src/shared/types';

test('compiled current-caption lookup matches interval scan for overlaps, gaps and edited array revisions',()=>{
 let seed=42;
 for(let sample=0;sample<10;sample++){
  const rows:Caption[]=Array.from({length:150},(_,i)=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return {id:`${i}`,start:i*.2,end:i*.2+(seed%100)/10+.1,text:'Explicit timing test.',translation:'测试',source:'manual'};});
  const lookup=compileCaptionIndex(rows),bounds=derivePlaybackBounds(rows,undefined,{capDisplayTail:true});
  for(let i=0;i<500;i++){
   const time=i*.1;let expected=-1;for(let j=0;j<bounds.length;j++)if(bounds[j].start<=time&&bounds[j].end>time)expected=j;
   assert.equal(lookup(time),expected);assert.equal(indexedCaptionAt(rows,time),expected);
  }
  const edited=rows.map((row,i)=>i===0?{...row,end:100}:row);
  assert.equal(indexedCaptionAt(rows,99),-1);assert.equal(indexedCaptionAt(edited,99),0);
 }
 const lookup=compileCaptionIndex([]);for(const time of [0,-1,NaN,Infinity])assert.equal(lookup(time),-1);
});
