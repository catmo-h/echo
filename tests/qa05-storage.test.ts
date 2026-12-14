import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,readdirSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalStore} from '../src/main/store';
import {editCaption,restoreCaption} from '../src/core/learning';
import {parseVideoURL,videoURL} from '../src/shared/video';
import type {Caption,VideoRecord,SavedSentence,Recording} from '../src/shared/types';

const row:Caption={id:'same-caption-id',start:2,end:4,text:'Original part.',translation:'原始分段。',source:'bilibili'};
const part=(page:number):VideoRecord=>({id:`bilibili:BV59cc94a53c:p${page}`,url:`https://www.bilibili.com/video/BV59cc94a53c/?p=${page}`,title:`P${page}`,captions:[{...row,text:`Original part ${page}.`}],position:page,speed:page===1?.5:.75,subtitleMode:page===1?'hidden':'english',updatedAt:1});
const legacy:VideoRecord={...part(1),id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Legacy YouTube',captions:[{...row,source:'youtube'}]};
function fixture(t:test.TestContext){const dir=mkdtempSync(join(tmpdir(),'tingju-qa05-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
function saved(video:VideoRecord,id:string):SavedSentence{return {id,videoId:video.id,videoTitle:video.title,url:video.url,caption:video.captions[0],familiarity:'new',createdAt:2};}
function recording(video:VideoRecord,id:string):Recording{return {id,videoId:video.id,captionId:row.id,createdAt:3,mimeType:'audio/mp4',duration:2};}

test('QA05 schema-1 library keeps old data, Bilibili original sources and favorite snapshots through edit/restore/restart',t=>{
 const dir=fixture(t),path=join(dir,'state.json');
 writeFileSync(path,JSON.stringify({schemaVersion:1,videos:[legacy],saved:[saved(legacy,'legacy-favorite')],recordings:[],settings:{chatModel:'legacy-model'}}));
 const initial=readFileSync(path,'utf8'),store=new LocalStore(dir);assert.equal(readFileSync(path,'utf8'),initial,'reading must not migrate destructively');
 const p1=part(1),p2=part(2);store.saveVideo(p1);store.saveVideo(p2);store.saveSentence(saved(p1,'p1-favorite'));store.saveSentence(saved(p2,'p2-favorite'));
 const edited=editCaption(p2.captions[0],{text:'Corrected second part.',translation:'修正第二段。',start:2.2,end:3.8});
 store.saveVideo({...p2,captions:[edited]});
 const reopened=new LocalStore(dir),snapshot=reopened.snapshot();
 assert.deepEqual(reopened.getVideo(legacy.id),legacy);assert.deepEqual(reopened.getVideo(p1.id),p1);
 assert.equal(snapshot.settings.chatModel,'legacy-model');assert.equal(snapshot.saved.find(s=>s.id==='p2-favorite')?.caption.text,'Original part 2.');
 assert.equal(reopened.getVideo(p2.id)?.captions[0].original?.source,'bilibili');
 const restored=restoreCaption(reopened.getVideo(p2.id)!.captions[0]);assert.deepEqual(restored,{...p2.captions[0],translationStale:false});
 reopened.saveVideo({...p2,captions:[restored]});
 const final=new LocalStore(dir).snapshot();assert.deepEqual(final.videos.find(v=>v.id===p2.id),{...p2,captions:[restored]});assert.equal(final.saved.length,3);
 // Caller-owned objects and returned snapshots cannot mutate persisted collections.
 p1.captions[0].text='outside mutation';snapshot.saved[0].caption.text='outside snapshot';
 assert.equal(new LocalStore(dir).getVideo(p1.id)?.captions[0].text,'Original part 1.');
});

test('QA05 failed recording commit removes only its draft and retained same-caption recordings remain part-specific',t=>{
 const dir=fixture(t);let fail=false;
 const codec={encrypt:(value:string)=>{if(fail)throw new Error('synthetic encryption failure');return Buffer.from(value).toString('base64');},decrypt:(value:string)=>Buffer.from(value,'base64').toString()};
 const store=new LocalStore(dir,codec);store.saveSettings({...store.getSettings(),apiKey:'fixture-key-only'});
 const p1=part(1),p2=part(2);store.saveVideo(p1);store.saveVideo(p2);
 store.saveRecording(recording(p1,'part-one'),new Uint8Array([1,2]));store.saveRecording(recording(p2,'part-two'),new Uint8Array([3,4]));
 const before=readFileSync(join(dir,'state.json'),'utf8');fail=true;
 assert.throws(()=>store.saveRecording(recording(p2,'failed-draft'),new Uint8Array([9,9])),/synthetic encryption/);
 assert.equal(readFileSync(join(dir,'state.json'),'utf8'),before);assert.equal(existsSync(join(dir,'recordings/failed-draft.audio')),false);
 assert.deepEqual(readdirSync(join(dir,'recordings')).sort(),['part-one.audio','part-two.audio']);
 assert.deepEqual(store.readRecording('part-one'),new Uint8Array([1,2]));assert.deepEqual(store.readRecording('part-two'),new Uint8Array([3,4]));
 fail=false;assert.throws(()=>store.saveRecording(recording(p2,'part-one'),new Uint8Array([5])),/已存在/);
 const reopened=new LocalStore(dir,codec);assert.equal(reopened.snapshot().recordings.find(r=>r.id==='part-two')?.videoId,p2.id);
 assert.ok(!before.includes('fixture-key-only'));assert.ok(!before.includes('cookies'));assert.deepEqual(Object.keys(reopened.snapshot()).sort(),['recordings','saved','settings','videos']);
});

test('QA05 malformed and ambiguous Bilibili identities never mutate videos, favorites or recording bytes',t=>{
 const dir=fixture(t),store=new LocalStore(dir),p2=part(2);store.saveVideo(p2);store.saveSentence(saved(p2,'keep'));store.saveRecording(recording(p2,'keep-audio'),new Uint8Array([3,4]));
 const before=readFileSync(join(dir,'state.json'),'utf8');
 for(const id of ['bilibili:BV59cc94a53c:p0','bilibili:BV59cc94a53c:p02','bilibili:BV59cc94a53c:p-2','bilibili:BV59cc94a53c:p2e0','bilibili:BV59cc94a53c:p100000','bilibili:BV59cc94a53c:p2/../1']){
  assert.throws(()=>store.saveVideo({...p2,id}));assert.throws(()=>store.saveSentence({...saved(p2,'bad'),videoId:id}));assert.throws(()=>store.saveRecording({...recording(p2,'bad-audio'),videoId:id},new Uint8Array([9])));
 }
 for(const suffix of ['?p=2&p=1','?p=2&p=2','?p=02','?p=2%20','?p=2.0','?p=0x2','?p='])assert.throws(()=>store.saveVideo({...p2,url:'https://www.bilibili.com/video/BV59cc94a53c/'+suffix}));
 assert.equal(readFileSync(join(dir,'state.json'),'utf8'),before);assert.deepEqual(store.readRecording('keep-audio'),new Uint8Array([3,4]));assert.deepEqual(readdirSync(join(dir,'recordings')),['keep-audio.audio']);
});

test('QA05 YouTube source URLs cannot smuggle a Bilibili key across the persisted provider boundary',t=>{
 const dir=fixture(t),store=new LocalStore(dir),p2=part(2);store.saveVideo(p2);const before=readFileSync(join(dir,'state.json'),'utf8');
 const urls=[`https://www.youtube.com/watch?v=${p2.id}`,`https://youtu.be/${p2.id}`,`https://www.youtube.com/shorts/${p2.id}`,`https://www.youtube.com/embed/${p2.id}`];
 for(const url of urls){assert.equal(parseVideoURL(url),null,url);assert.throws(()=>store.saveVideo({...p2,url}));assert.throws(()=>store.saveSentence({...saved(p2,'bad'),url}));}
 assert.equal(readFileSync(join(dir,'state.json'),'utf8'),before);
 assert.equal(parseVideoURL(videoURL(p2.id))?.key,p2.id);
});
