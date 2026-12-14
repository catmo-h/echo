import {after,before,test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process';
import {createInterface} from 'node:readline';
import {createServer,type ServerResponse} from 'node:http';
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';

// Real bundled backend, stdin/stdout transport and local HTTP provider. All
// platform metadata/captions/model answers below are explicit fixtures.
let root:string,binary:string,frontend:string;
before(async()=>{
 root=await mkdtemp(join(tmpdir(),'tingju-qa06-'));binary=join(root,'backend.cjs');frontend=join(root,'frontend');await mkdir(frontend);await writeFile(join(frontend,'index.html'),'QA06 fixture');
 await writeFile(join(root,'metadata.cjs'),`const realFetch=globalThis.fetch;globalThis.fetch=(input,options)=>{const u=new URL(String(input));if(u.hostname==='api.bilibili.com'){if(u.pathname!=='/x/web-interface/view'||u.searchParams.get('bvid')!=='BV59cc94a53c')throw Error('Unexpected fixture metadata request');return Promise.resolve(new Response(JSON.stringify({code:0,data:{bvid:'BV59cc94a53c',title:'QA06 platform fixture',pages:[{page:1,cid:101,part:'First',duration:10},{page:2,cid:202,part:'Second',duration:20}]}})));}if(u.hostname!=='127.0.0.1')throw Error('External network forbidden in QA06');return realFetch(input,options);};`);
 await build({entryPoints:[resolve('src/backend/service.ts')],outfile:binary,bundle:true,platform:'node',format:'cjs',logLevel:'silent',loader:{'.wav':'binary'}});
});
after(async()=>{if(root)await rm(root,{recursive:true,force:true});});
type Message={event?:string;id?:number|string;result?:any;error?:string;method?:string;args?:any[];data?:any;port?:number};
class RPC {
 child:ChildProcessWithoutNullStreams; messages:Message[]=[]; pending=new Map<number,{resolve:(v:any)=>void;reject:(e:Error)=>void;timer:ReturnType<typeof setTimeout>}>();next=0;stderr='';
 exit:Promise<number|null>;
 constructor(readonly dataDir:string){
  this.child=spawn(process.execPath,['--require',join(root,'metadata.cjs'),binary],{env:{...process.env,TINGJU_DATA_DIR:dataDir,TINGJU_FRONTEND_DIR:frontend,TINGJU_MEDIA_DIR:join(root,'absent'),TINGJU_SECRET_KEY:randomBytes(32).toString('base64'),TINGJU_PROXY_URL:'',HTTP_PROXY:'',HTTPS_PROXY:''},stdio:['pipe','pipe','pipe']});
  this.child.stderr.on('data',c=>this.stderr+=c.toString());this.exit=new Promise(resolve=>this.child.once('exit',code=>{for(const p of this.pending.values()){clearTimeout(p.timer);p.reject(Error('Backend exited'));}this.pending.clear();resolve(code);}));
  createInterface({input:this.child.stdout}).on('line',line=>{const m=JSON.parse(line) as Message;this.messages.push(m);if(typeof m.id==='number'){const p=this.pending.get(m.id);if(p){clearTimeout(p.timer);this.pending.delete(m.id);m.error?p.reject(Error(m.error)):p.resolve(m.result);}}});
 }
 send(m:unknown){if(this.child.stdin.writable)this.child.stdin.write(JSON.stringify(m)+'\n');}
 call(method:string,...args:any[]):Promise<any>{const id=++this.next;return new Promise((resolve,reject)=>{const timer=setTimeout(()=>{this.pending.delete(id);reject(Error('RPC fixture timeout'));},7000);this.pending.set(id,{resolve,reject,timer});this.send({id,method,args});});}
 async wait(match:(m:Message)=>boolean,from=0):Promise<Message>{const deadline=Date.now()+7000;while(Date.now()<deadline){const m=this.messages.slice(from).find(match);if(m)return m;await new Promise(r=>setTimeout(r,5));}throw Error('Fixture event timeout');}
 reply(m:Message,result?:any,error?:string){this.send({hostResponse:m.id,result,error});}
 async stop(){if(this.child.exitCode===null)this.child.stdin.end();return Promise.race([this.exit,new Promise<never>((_,reject)=>{const t=setTimeout(()=>{this.child.kill('SIGKILL');reject(Error('Backend failed to shut down'));},3000);t.unref();})]);}
}
const p1='bilibili:BV59cc94a53c:p1',p2='bilibili:BV59cc94a53c:p2';
const tracks=(id:string)=>[{provider:'bilibili',videoId:id,cid:id===p1?'101':'202',format:'bilibili-json',languageCode:'en',baseUrl:`https://i0.hdslb.com/bfs/subtitle/${id===p1?'first':'second'}.json`}];
async function start(name:string){const r=new RPC(join(root,name));await r.wait(m=>m.event==='ready');return r;}
async function feed(r:RPC,id:string,from=0){const request=await r.wait(m=>m.event==='hostRequest'&&m.method==='captionTracks'&&m.args?.[0]===id,from);r.reply(request,tracks(id));const text=await r.wait(m=>m.event==='hostRequest'&&m.method==='fetchCaptions',from);r.reply(text,JSON.stringify({body:[{from:1,to:3,content:id===p1?'First part.':'Second part.'}]}));}
function modelReply(res:ServerResponse,body:string){const data=JSON.parse(JSON.parse(body).messages.at(-1).content);res.setHeader('content-type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(data.words?{sentences:[{start:0,end:data.words.length-1}]}:data.items?{items:data.items.map((item:any)=>({id:item.id,translation:`测试译文 ${item.text}`}))}:{translation:`测试译文 ${data.text}`})}}]}));}
async function model(handler:(res:ServerResponse,body:string)=>void=modelReply){const server=createServer((req,res)=>{let body='';req.setEncoding('utf8');req.on('data',c=>body+=c);req.on('end',()=>{const data=JSON.parse(JSON.parse(body).messages.at(-1).content);if(data.words)modelReply(res,body);else handler(res,body);});});await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));return {server,url:`http://127.0.0.1:${(server.address() as {port:number}).port}`,close:async()=>{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));}};}
async function configure(r:RPC,url:string){const s=await r.call('snapshot');await r.call('saveSettings',{...s.settings,apiBaseUrl:url,apiKey:'qa06-fixture-secret',chatModel:'fixture'});}

test('QA06 delayed P1 host reply after P2 completion cannot publish stale captions or overwrite P2 metadata',async()=>{
 const m=await model(),r=await start('late-host');try{
  await configure(r,m.url);const first=r.call('prepareVideo',p1);const firstRejected=assert.rejects(first,/取消/);const old=await r.wait(x=>x.event==='hostRequest'&&x.method==='captionTracks');
  const at=r.messages.length,second=r.call('prepareVideo',p2);await firstRejected;await feed(r,p2,at);const result=await second;
  assert.equal(result.title,'QA06 platform fixture · P2 Second');assert.equal(result.url,'https://www.bilibili.com/video/BV59cc94a53c/?p=2');assert.equal(result.captions[0].text,'Second part.');
  r.reply(old,tracks(p1));await r.call('snapshot');const saved=await r.call('snapshot');assert.deepEqual(saved.videos.map((v:any)=>v.id),[p2]);
  assert.equal(r.messages.some(x=>x.event==='video'&&x.data.id===p1),false);assert.equal(r.messages.some(x=>x.event==='job'&&x.data.videoId===p1&&x.data.status==='complete'),false);
 }finally{await r.stop();await m.close();}
});

test('QA06 cancellation during real local translation aborts publication and the same part can retry cleanly',async()=>{
 let held:ServerResponse|undefined,heldBody='',respond=false;const m=await model((res,body)=>{if(respond)modelReply(res,body);else{held=res;heldBody=body;}}),r=await start('translation-cancel');try{
  await configure(r,m.url);const first=r.call('prepareVideo',p1);const rejection=assert.rejects(first,/取消/);await feed(r,p1);
  const deadline=Date.now()+3000;while(!held&&Date.now()<deadline)await new Promise(r=>setTimeout(r,5));assert.ok(held,'Provider must receive a real HTTP request');
  await r.call('cancelJob');await r.call('cancelJob');await rejection;modelReply(held!,heldBody);
  const retained=(await r.call('snapshot')).videos;assert.equal(retained.length,0);assert.equal(r.messages.some(x=>x.event==='job'&&x.data.status==='complete'),false);
  respond=true;const at=r.messages.length,retry=r.call('prepareVideo',p1);const result=await retry;assert.equal(r.messages.slice(at).some(x=>x.event==='hostRequest'),false);assert.equal(result.captions[0].translation,'测试译文 First part.');
  assert.equal(r.messages.filter(x=>x.event==='video'&&x.data.captionStatus==='ready').length,1);assert.deepEqual(await readdir(join(r.dataDir,'processing')),[]);
 }finally{await r.stop();await m.close();}
});

test('QA06 host failure and provider HTTP failure keep prior learning data and allow retry without leaking response bodies',async()=>{
 let status=503;const m=await model((res,body)=>{if(status!==200){res.statusCode=status;res.end('upstream private qa06-fixture-secret');}else modelReply(res,body);}),r=await start('retry-errors');try{
  await configure(r,m.url);const existing={id:'fixture6745',url:'https://www.youtube.com/watch?v=fixture6745',title:'Existing lesson fixture',captions:[{id:'kept',start:1,end:2,text:'Keep this.',translation:'保留。',source:'youtube'}],position:1.4,speed:.75,subtitleMode:'hidden',updatedAt:1};await r.call('saveVideo',existing);const first=r.call('prepareVideo',p1);const failed=assert.rejects(first,/页面暂不可用/);const host=await r.wait(x=>x.event==='hostRequest'&&x.method==='captionTracks');r.reply(host,undefined,'页面暂不可用');await failed;
  let at=r.messages.length;const second=r.call('prepareVideo',p1);const httpFailed=assert.rejects(second,(e:Error)=>{assert.ok(!e.message.includes('qa06-fixture-secret'));return /服务|失败|503/.test(e.message);});await feed(r,p1,at);await httpFailed;
  const preserved=(await r.call('snapshot')).videos;assert.deepEqual(preserved.find((v:any)=>v.id===existing.id),existing);assert.equal(preserved.find((v:any)=>v.id===p1),undefined);assert.equal(r.messages.some(x=>x.event==='video'&&x.data.captionStatus==='ready'),false);
  status=200;at=r.messages.length;const third=r.call('prepareVideo',p1);const result=await third;assert.equal(r.messages.slice(at).some(x=>x.event==='hostRequest'),false);assert.equal(result.id,p1);assert.equal(result.title,'QA06 platform fixture · P1 First');assert.equal(r.messages.filter(x=>x.event==='video'&&x.data.captionStatus==='ready').length,1);
  const errors=r.messages.filter(x=>x.error||x.data?.error);assert.ok(!JSON.stringify(errors).includes('qa06-fixture-secret'));
 }finally{await r.stop();await m.close();}
});

test('QA06 EOF during an unanswered native host request cancels active work and removes processing files',async()=>{
 const r=await start('eof-active');const pending=r.call('prepareVideo',p2);const rejected=assert.rejects(pending);await r.wait(m=>m.event==='hostRequest'&&m.method==='captionTracks');assert.equal(await r.stop(),0);await rejected;
 assert.deepEqual(await readdir(join(r.dataDir,'processing')),[]);assert.equal(r.messages.some(x=>x.event==='job'&&x.data.status==='complete'),false);
});
