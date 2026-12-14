import test from 'node:test';
import assert from 'node:assert/strict';
import {DictionaryService} from '../src/main/dictionary';
const uk='https://api.dictionaryapi.dev/media/pronunciations/en/hello-uk.mp3';
const us='https://api.dictionaryapi.dev/media/pronunciations/en/hello-us.mp3';
const response=(phonetics:unknown[])=>new Response(JSON.stringify([{word:'hello',phonetics}]),{status:200,headers:{'content-type':'application/json'}});

test('live-shaped dictionary records retain only present UK/US recordings and cache concurrent normalized words',async()=>{
 let requests=0;const dictionary=new DictionaryService((async(input,init)=>{requests++;assert.equal(String(input),'https://api.dictionaryapi.dev/api/v2/entries/en/hello');assert.equal(init?.redirect,'error');assert.ok(init?.signal);assert.equal(init?.headers,undefined);return response([{text:'/həˈləʊ/',audio:uk},{text:'/həˈloʊ/',audio:''},{audio:uk}]);}) as typeof fetch);
 const [first,second]=await Promise.all([dictionary.pronunciations(' Hello '),dictionary.pronunciations('HELLO')]);assert.equal(requests,1);assert.deepEqual(first,[{accent:'uk',url:uk,source:'Free Dictionary API / Wiktionary'}]);assert.deepEqual(second,first);
});
test('dictionary accepts returned US and gstatic GB audio without guessing missing accents',async()=>{
 const gb='https://ssl.gstatic.com/dictionary/static/sounds/20200429/example_gb_1.mp3';
 const dictionary=new DictionaryService((async()=>response([{audio:us},{audio:gb},{audio:'https://api.dictionaryapi.dev/media/hello.mp3'}])) as typeof fetch);
 assert.deepEqual((await dictionary.pronunciations('hello')).map(c=>[c.accent,c.url]),[['us',us],['uk',gb]]);
});
test('invalid terms never make requests and untrusted, insecure or credential-bearing audio is rejected',async()=>{
 let calls=0;const dictionary=new DictionaryService((async()=>{calls++;return response([{audio:'https://api.dictionaryapi.dev.evil.example/hello-us.mp3'},{audio:'http://api.dictionaryapi.dev/hello-us.mp3'},{audio:'https://name:secret@api.dictionaryapi.dev/hello-us.mp3'},{audio:'https://api.dictionaryapi.dev:444/hello-us.mp3'},{audio:'https://127.0.0.1/hello-us.mp3'},{audio:'javascript:alert(1)'},{audio:uk}]);}) as typeof fetch);
 for(const term of ['hello world','https://example.test/', 'あいう','a'.repeat(81),'../../private','hello\nworld'])assert.deepEqual(await dictionary.pronunciations(term),[]);
 assert.equal(calls,0);assert.deepEqual((await dictionary.pronunciations('hello')).map(c=>c.url),[uk]);
});
test('dictionary HTTP failures are retryable, 404 is empty, and oversized replies are rejected',async()=>{
 let calls=0;const dictionary=new DictionaryService((async()=>{calls++;return calls===1?new Response('private-fixture-body',{status:503}):response([{audio:uk}]);}) as typeof fetch);
 await assert.rejects(dictionary.pronunciations('hello'),error=>error instanceof Error&&!error.message.includes('private-fixture-body'));
 assert.equal((await dictionary.pronunciations('hello')).length,1);assert.equal(calls,2);
 assert.deepEqual(await new DictionaryService((async()=>new Response('',{status:404})) as typeof fetch).pronunciations('missing'),[]);
 await assert.rejects(new DictionaryService((async()=>new Response(' '.repeat(1_000_001))) as typeof fetch).pronunciations('huge'),/过大/);
});
