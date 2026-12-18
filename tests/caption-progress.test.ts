import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,readdirSync,statSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {CaptionDrafts,mergeManualCaptions,preserveFinishedTranslations} from '../src/backend/caption-progress';
import {LocalStore} from '../src/main/store';
import type {VideoRecord} from '../src/shared/types';
const base:VideoRecord={id:'bilibili:BV59cc94a53c:p1',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=1',title:'Explicit test fixture',captions:[{id:'one',start:1,end:3,text:'Test only.',translation:'',source:'bilibili'}],position:0,speed:1,subtitleMode:'both',captionStatus:'translating',updatedAt:1};
test('caption drafts are private, isolated by platform part and strictly validated on read',()=>{
 const root=mkdtempSync(join(tmpdir(),'tingju-drafts-'));try{
  const directory=join(root,'caption-drafts'),drafts=new CaptionDrafts(directory);drafts.save(base);const p2={...base,id:'bilibili:BV59cc94a53c:p2',url:'https://www.bilibili.com/video/BV59cc94a53c/?p=2'};drafts.save(p2);
  assert.equal(statSync(directory).mode&0o777,0o700);for(const file of readdirSync(directory))assert.equal(statSync(join(directory,file)).mode&0o777,0o600);
  assert.deepEqual(new CaptionDrafts(directory).read(base.id),base);assert.deepEqual(drafts.read(p2.id),p2);drafts.remove(base.id);assert.equal(drafts.read(base.id),undefined);assert.deepEqual(drafts.read(p2.id),p2);
  const file=join(directory,readdirSync(directory)[0]);writeFileSync(file,JSON.stringify({...p2,id:base.id}));assert.throws(()=>drafts.read(p2.id),/缓存无法读取/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
test('in-flight restore and manual timing edits override later generated batches without changing untouched rows',()=>{
 const old=base.captions[0],generated={...old,translation:'模型译文'},manual={...old,text:'Edited.',start:1.5,end:3.5,source:'manual' as const};
 assert.deepEqual(mergeManualCaptions([generated],[manual]),[manual]);
 // Restore is an explicit edit even though its source becomes original again.
 assert.deepEqual(mergeManualCaptions([generated],[manual],new Map([[old.id,old]])),[old]);
 const incoming={...base,captions:[old]},current={...base,captionStatus:'ready' as const,captions:[generated]};
 assert.equal(preserveFinishedTranslations(incoming,current).captions[0].translation,'模型译文');assert.equal(preserveFinishedTranslations(incoming,current).captionStatus,'ready');
});
test('translation preservation matches unchanged identity, original text and timing while respecting manual and stale edits',()=>{
 const first=base.captions[0],ids=['same','text','start','end','manual','stale','complete','missing'];
 const incoming={...base,captions:ids.map(id=>({...first,id}))},current={...base,captions:incoming.captions.filter(c=>c.id!=='missing').map(c=>({...c,translation:'Saved Chinese '+c.id}))};
 incoming.captions[1].text='Edited original.';incoming.captions[2].start=.5;incoming.captions[3].end=4;incoming.captions[4].source='manual';incoming.captions[5].translationStale=true;incoming.captions[6].translation='Already translated';
 const before=structuredClone({incoming,current}),result=preserveFinishedTranslations(incoming,current);
 assert.deepEqual(result.captions.map(c=>c.translation),['Saved Chinese same','','','','','','Already translated','']);
 assert.deepEqual({incoming,current},before,'Preservation must not mutate either input');
});
test('independent transcription credentials encrypt, restore and clear without exposing plaintext or changing translation credentials',()=>{
 const root=mkdtempSync(join(tmpdir(),'tingju-asr-key-'));const codec={encrypt:(value:string)=>Buffer.from('fixture:'+value).toString('base64'),decrypt:(value:string)=>Buffer.from(value,'base64').toString().slice(8)};
 try{
  const store=new LocalStore(root,codec),settings={...store.getSettings(),apiKey:'translation-secret-fixture',transcriptionBaseUrl:'https://asr.example/v1',transcriptionApiKey:'asr-secret-fixture'};store.saveSettings(settings);
  const disk=readFileSync(join(root,'state.json'),'utf8');assert.ok(!disk.includes(settings.apiKey));assert.ok(!disk.includes(settings.transcriptionApiKey));assert.match(disk,/encryptedTranscriptionApiKey/);
  assert.deepEqual(new LocalStore(root,codec).getSettings(),settings);store.saveSettings({...settings,transcriptionApiKey:''});const cleared=new LocalStore(root,codec).getSettings();assert.equal(cleared.apiKey,settings.apiKey);assert.equal(cleared.transcriptionApiKey,'');
  assert.throws(()=>new LocalStore(root),/无法解锁/);
  const invalid={...JSON.parse(readFileSync(join(root,'state.json'),'utf8')),settings:{transcriptionApiKey:'plaintext-fixture'}};writeFileSync(join(root,'state.json'),JSON.stringify(invalid));assert.throws(()=>new LocalStore(root,codec),/未加密/);
 }finally{rmSync(root,{recursive:true,force:true});}
});


test('process interruption recovers caption checkpoints before commit and finalizes them after the state rename',()=>{
 for(const phase of ['before','after']){
  mkdirSync(resolve('work'),{recursive:true});
  const root=mkdtempSync(resolve('work','caption-transaction-crash-'));
  try{
   const store=new LocalStore(root),drafts=new CaptionDrafts(join(root,'caption-drafts'));
   const previous={...base,captionStatus:'ready' as const,captions:[{...base.captions[0],translation:'Previous Chinese'}]};
   const next={...previous,captions:[{...previous.captions[0],text:'Replaced synthetic sentence.',translation:'New Chinese'}],updatedAt:2};
   store.saveVideo(previous);drafts.save(base);drafts.saveRollback(previous);
   const originalFiles=new Map(readdirSync(join(root,'caption-drafts')).map(name=>[name,readFileSync(join(root,'caption-drafts',name),'utf8')]));
   const script=`import {LocalStore} from ${JSON.stringify(resolve('src/main/store.ts'))};import {CaptionDrafts} from ${JSON.stringify(resolve('src/backend/caption-progress.ts'))};const root=${JSON.stringify(root)},store=new LocalStore(root),drafts=new CaptionDrafts(root+'/caption-drafts');drafts.commitReplacement(${JSON.stringify(base.id)},()=>{if(${JSON.stringify(phase)}==='before')process.exit(71);store.saveVideo(${JSON.stringify(next)});process.exit(72);},{rollback:${JSON.stringify(previous)}});`;
   const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script],{encoding:'utf8'});
   assert.equal(child.status,phase==='before'?71:72,child.stderr);
   assert.ok(readdirSync(join(root,'caption-drafts')).some(name=>name.startsWith('transaction-')));
   const reopened=new CaptionDrafts(join(root,'caption-drafts'));
   const disk=new LocalStore(root);
   if(phase==='before'){
    assert.deepEqual(disk.getVideo(base.id),previous);assert.deepEqual(reopened.read(base.id),base);
    for(const [name,content] of originalFiles)assert.equal(readFileSync(join(root,'caption-drafts',name),'utf8'),content);
   }else{
    assert.deepEqual(disk.getVideo(base.id),next);assert.equal(reopened.read(base.id),undefined);
    assert.deepEqual(reopened.readRollback(base.id),previous);
   }
   assert.equal(readdirSync(join(root,'caption-drafts')).some(name=>name.startsWith('transaction-')||name.endsWith('.pending')),false);
  }finally{rmSync(root,{recursive:true,force:true});}
 }
});


test('interrupted rollback never deletes recovery data until restored state is authoritative on disk',()=>{
 for(const phase of ['before','after']){
  mkdirSync(resolve('work'),{recursive:true});
  const root=mkdtempSync(resolve('work','caption-rollback-crash-'));
  try{
   const store=new LocalStore(root),drafts=new CaptionDrafts(join(root,'caption-drafts'));
   const previous={...base,captionStatus:'ready' as const,captions:[{...base.captions[0],translation:'Preserved original'}]};
   const current={...previous,captions:[{...previous.captions[0],text:'Repaired fixture.',translation:'Repaired Chinese'}],updatedAt:2};
   store.saveVideo(current);drafts.save({...current,captionStatus:'translating'});drafts.saveRollback(previous);
   const script=`import {LocalStore} from ${JSON.stringify(resolve('src/main/store.ts'))};import {CaptionDrafts} from ${JSON.stringify(resolve('src/backend/caption-progress.ts'))};const root=${JSON.stringify(root)},store=new LocalStore(root),drafts=new CaptionDrafts(root+'/caption-drafts');drafts.commitReplacement(${JSON.stringify(base.id)},()=>{if(${JSON.stringify(phase)}==='before')process.exit(73);store.saveVideo(${JSON.stringify(previous)});process.exit(74);},{removeRollback:true});`;
   const child=spawnSync(process.execPath,['--import','tsx','--input-type=module','-e',script],{encoding:'utf8'});
   assert.equal(child.status,phase==='before'?73:74,child.stderr);
   const reopened=new CaptionDrafts(join(root,'caption-drafts'));
   if(phase==='before'){
    assert.deepEqual(new LocalStore(root).getVideo(base.id),current);
    assert.deepEqual(reopened.readRollback(base.id),previous);assert.ok(reopened.read(base.id));
   }else{
    assert.deepEqual(new LocalStore(root).getVideo(base.id),previous);
    assert.equal(reopened.readRollback(base.id),undefined);assert.equal(reopened.read(base.id),undefined);
   }
   assert.equal(readdirSync(join(root,'caption-drafts')).some(name=>name.startsWith('transaction-')||name.endsWith('.pending')),false);
  }finally{rmSync(root,{recursive:true,force:true});}
 }
});
