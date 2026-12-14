import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { LocalStore } from '../src/main/store';
import type { VideoRecord, SavedSentence, Recording } from '../src/shared/types';

const video:VideoRecord={id:'abcdefghijk',url:'https://www.youtube.com/watch?v=abcdefghijk',title:'Test lesson',captions:[{id:'cue-1',start:1,end:3,text:'Keep learning.',translation:'继续学习。',source:'manual',original:{text:'Keep leaning.',translation:'继续倾斜。',start:0.9,end:3.1},translationStale:false}],position:2,speed:0.75,subtitleMode:'hidden',updatedAt:1};
const sentence:SavedSentence={id:'sentence-1',videoId:video.id,videoTitle:video.title,url:video.url,caption:video.captions[0],familiarity:'learning',createdAt:1};
const recording:Recording={id:'recording-1',videoId:video.id,captionId:'cue-1',createdAt:1,mimeType:'audio/webm;codecs=opus',duration:2};
function fixture(t:test.TestContext){const dir=mkdtempSync(join(tmpdir(),'tingju-store-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
function codec(){
 const key=randomBytes(32);
 return {
  encrypt(value:string){const nonce=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,nonce);const bytes=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([nonce,cipher.getAuthTag(),bytes]).toString('base64');},
  decrypt(value:string){const bytes=Buffer.from(value,'base64'),decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));decipher.setAuthTag(bytes.subarray(12,28));return Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8');}
 };
}

test('persists progress, manual corrections, favorites, familiarity and recordings across restart',t=>{
 const dir=fixture(t),s=new LocalStore(dir);s.saveVideo(video);s.saveSentence(sentence);s.saveRecording(recording,new Uint8Array([1,2,3]));
 const reopened=new LocalStore(dir);assert.deepEqual(reopened.getVideo(video.id),video);assert.deepEqual(reopened.snapshot().saved,[sentence]);assert.deepEqual(reopened.snapshot().recordings,[recording]);assert.deepEqual(reopened.readRecording(recording.id),new Uint8Array([1,2,3]));
 const copy=reopened.snapshot();copy.videos[0].captions[0].text='changed externally';assert.equal(reopened.getVideo(video.id)?.captions[0].text,'Keep learning.');
 reopened.removeSentence(sentence.id);reopened.removeRecording(recording.id);assert.equal(new LocalStore(dir).snapshot().saved.length,0);assert.equal(existsSync(join(dir,'recordings','recording-1.audio')),false);
});
test('corrupt file is preserved and opening does not replace it with empty data',t=>{
 const dir=fixture(t),file=join(dir,'state.json');writeFileSync(file,'{"videos":[');assert.throws(()=>new LocalStore(dir),/原文件已保留/);assert.equal(readFileSync(file,'utf8'),'{"videos":[');
});
test('recording path traversal and overwrite are rejected without losing retained audio',t=>{
 const dir=fixture(t),s=new LocalStore(dir);s.saveRecording(recording,new Uint8Array([1,2,3]));
 for(const id of ['../escape','/tmp/escape','a/b','..','a\\b']){assert.throws(()=>s.saveRecording({...recording,id},new Uint8Array([1])));assert.throws(()=>s.readRecording(id));assert.throws(()=>s.removeRecording(id));}
 assert.throws(()=>s.saveRecording(recording,new Uint8Array([9])),/已存在/);assert.deepEqual(s.readRecording(recording.id),new Uint8Array([1,2,3]));assert.deepEqual(readdirSync(join(dir,'recordings')),['recording-1.audio']);
});
test('encrypted credential survives reopening without appearing in disk JSON',t=>{
 const dir=fixture(t),encryption=codec(),s=new LocalStore(dir,encryption);const settings={...s.getSettings(),apiKey:'test-key-must-not-be-plaintext',apiBaseUrl:'http://127.0.0.1:3425'};
 s.saveSettings(settings);s.saveVideo(video);const disk=readFileSync(join(dir,'state.json'),'utf8');assert.ok(!disk.includes(settings.apiKey));assert.ok(!disk.includes('"apiKey"'));assert.equal(new LocalStore(dir,encryption).getSettings().apiKey,settings.apiKey);assert.throws(()=>new LocalStore(dir),/原文件已保留/);assert.equal(readFileSync(join(dir,'state.json'),'utf8'),disk);
});
test('failure to protect a secret leaves prior settings and file untouched',t=>{
 const dir=fixture(t),s=new LocalStore(dir);s.saveSettings({...s.getSettings(),chatModel:'previous'});const previous=readFileSync(join(dir,'state.json'),'utf8');assert.throws(()=>s.saveSettings({...s.getSettings(),chatModel:'next',apiKey:'private-test-key'}),/原设置已保留/);assert.equal(s.getSettings().chatModel,'previous');assert.equal(readFileSync(join(dir,'state.json'),'utf8'),previous);
});
test('invalid caption timing and oversized recordings never mutate existing data',t=>{
 const dir=fixture(t),s=new LocalStore(dir);s.saveVideo(video);const old=readFileSync(join(dir,'state.json'),'utf8');for(const range of [[3,2],[NaN,3],[-1,2],[1,Infinity]])assert.throws(()=>s.saveVideo({...video,captions:[{...video.captions[0],start:range[0],end:range[1]}]}));
 assert.throws(()=>s.saveRecording(recording,new Uint8Array(20*1024*1024+1)));assert.equal(readFileSync(join(dir,'state.json'),'utf8'),old);assert.deepEqual(readdirSync(join(dir,'recordings')),[]);
});
test('older records receive missing optional collections and settings defaults',t=>{
 const dir=fixture(t);writeFileSync(join(dir,'state.json'),JSON.stringify({videos:[video],settings:{chatModel:'kept-model'}}));const s=new LocalStore(dir);assert.equal(s.getSettings().chatModel,'kept-model');assert.equal(s.getSettings().whisperModel,'tiny.en');assert.deepEqual(s.snapshot().saved,[]);
});

test('Bilibili parts coexist with legacy YouTube records across restart and reject mismatched source parts',t=>{
 const dir=fixture(t),s=new LocalStore(dir);
 // Start from an existing schema-1 YouTube library, then introduce Bilibili.
 s.saveVideo(video);s.saveSentence(sentence);s.saveRecording(recording,new Uint8Array([1,2,3]));
 const makePart=(page:number):VideoRecord=>({...video,id:`bilibili:BV59cc94a53c:p${page}`,url:`https://www.bilibili.com/video/BV59cc94a53c/?p=${page}`,title:`BBC / P${page}`,position:page*3,captions:[{...video.captions[0],source:'bilibili',original:undefined,text:`Part ${page}`} ]});
 const p1=makePart(1),p2=makePart(2);s.saveVideo(p1);s.saveVideo(p2);
 s.saveSentence({...sentence,id:'bili-sentence',videoId:p2.id,url:p2.url,videoTitle:p2.title,caption:p2.captions[0]});
 s.saveRecording({...recording,id:'bili-recording',videoId:p2.id},new Uint8Array([4,5]));
 const reopened=new LocalStore(dir);assert.deepEqual(reopened.getVideo(video.id),video);
 assert.equal(reopened.getVideo(p1.id)?.position,3);assert.equal(reopened.getVideo(p2.id)?.position,6);
 assert.equal(reopened.snapshot().saved.find(x=>x.id==='bili-sentence')?.videoId,p2.id);
 assert.deepEqual(reopened.readRecording('bili-recording'),new Uint8Array([4,5]));
 const before=readFileSync(join(dir,'state.json'),'utf8');
 for(const url of [p1.url,'https://www.bilibili.com.evil.test/video/BV59cc94a53c/?p=2',video.url]){
  assert.throws(()=>reopened.saveVideo({...p2,url}));
  assert.throws(()=>reopened.saveSentence({...sentence,id:'invalid',videoId:p2.id,url}));
 }
 assert.equal(readFileSync(join(dir,'state.json'),'utf8'),before);
});
