import type {Caption} from '../shared/types';
import {derivePlaybackBounds} from './captionTiming';

/** Compile once per immutable transcript revision. Supports gaps and nested manual overlaps. */
export function compileCaptionIndex(captions:readonly Caption[]):(time:number)=>number {
 const bounds=derivePlaybackBounds(captions,undefined,{capDisplayTail:true});
 let size=1;while(size<bounds.length)size*=2;
 const ends=new Float64Array(size*2);ends.fill(-Infinity);
 bounds.forEach((b,i)=>ends[size+i]=b.end);
 for(let i=size-1;i>0;i--)ends[i]=Math.max(ends[i*2],ends[i*2+1]);
 return time=>{
  if(!Number.isFinite(time)||time<0||!bounds.length)return -1;
  let low=0,high=bounds.length;
  while(low<high){const mid=(low+high)>>>1;if(bounds[mid].start<=time)low=mid+1;else high=mid;}
  const rightmost=(node:number,start:number,end:number):number=>{
   if(start>=low||ends[node]<=time)return -1;
   if(end-start===1)return start;
   const mid=(start+end)>>>1,right=rightmost(node*2+1,mid,end);
   return right>=0?right:rightmost(node*2,start,mid);
  };
  return rightmost(1,0,size);
 };
}

const indexes=new WeakMap<readonly Caption[],(time:number)=>number>();
/** Callers replace caption arrays on edit. The array identity is the transcript revision. */
export function indexedCaptionAt(captions:readonly Caption[],time:number):number {
 let index=indexes.get(captions);if(!index){index=compileCaptionIndex(captions);indexes.set(captions,index);}return index(time);
}
