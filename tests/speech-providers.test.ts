import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { speechPresets, speechProvider, selectSpeechProvider } from '../src/shared/speech-models';
import { exportModelProfiles, speechConnection } from '../src/shared/model-settings';
import { requestTimedTranscription, timedTranscript } from '../src/main/speech-providers';
import { transcribeGemini } from '../src/main/online-asr';
import { modelResponseError } from '../src/main/model-service';
import { parseCaptionText } from '../src/main/caption-normalization';
import type { AppSettings } from '../src/shared/types';

const audio = new Uint8Array(readFileSync('src/main/assets/speech-connection-test.wav'));
const fixture: AppSettings = {
  apiBaseUrl: 'https://chat.example.test', apiKey: 'text-fixture', chatModel: 'chat', transcriptionModel: 'whisper-1',
  transcriptionProvider: 'local', transcriptionProtocol: 'openai', whisperModel: 'tiny.en', ytDlpPath: '', ffmpegPath: '', whisperPath: '', proxyUrl: '',
  transcriptionBaseUrl: 'https://api.openai.com/v1', transcriptionApiKey: 'speech-fixture', reuseTextServiceForASR: false,
};
const word = {text: 'Example.', start: 0.25, end: 1.45};
const timings = {text: word.text, begin_time: 250, end_time: 1450};
const utterance = {text: word.text, start_time: 250, end_time: 1450};
const results = {
  dashscope: {output: {text: word.text, sentence: {...timings, sentence_end: true, words: [{...timings,text:'Example',punctuation:'.'}]}}},
  volcengine: {result: {text: word.text, utterances: [{...utterance,words:[utterance]}]}},
  deepgram: {results: {utterances: [{...word, transcript: word.text, words:[{...word,word:'example',punctuated_word:word.text}]}]}},
};

for (const [vendor, preset] of Object.entries(speechPresets)) for (const model of preset.models) {
  test('speech transport and timestamp conversion with a controlled response: ' + vendor + ' / ' + model, async () => {
    let sent: Request | undefined;
    const protocol = preset.protocol;
    const fetchImpl: typeof fetch = async (url, init) => {
      sent = new Request(url, init);
      if (protocol === 'gemini') return Response.json({candidates: [{content:{parts: [{text:JSON.stringify({segments:[word]})}]}}]});
      if (protocol === 'openai') return Response.json({segments:[word]});
      return Response.json(results[protocol], {headers:{'X-Api-Status-Code':'20000000'}});
    };
    const args = {model, audio, duration:2.485, apiKey:'fixture-access', baseUrl:preset.baseUrl, language:'auto' as const, fetchImpl, filename:'sample.wav'};
    const captions = protocol === 'gemini' ? await transcribeGemini(args)
      : parseCaptionText(JSON.stringify(await requestTimedTranscription(protocol, args)), 'automatic');
    assert.deepEqual(captions.map(({text,start,end})=>({text,start,end})),[word]);
    assert.ok(sent);
    assert.equal(sent.redirect,'error');
    assert.equal(sent.method,'POST');
    const url = new URL(sent.url);
    assert.equal(url.origin,new URL(preset.baseUrl).origin);
    const body = Buffer.from(audio).toString('base64');
    if (protocol === 'openai') {
      assert.equal(url.pathname,(vendor==='groq'?'/openai':'')+'/v1/audio/transcriptions');
      assert.equal(sent.headers.get('authorization'),'Bearer fixture-access');
      const form = await sent.formData();
      assert.equal(form.get('model'),model);
      const diarize = model==='gpt-4o-transcribe-diarize';
      assert.equal(form.get('response_format'),diarize?'diarized_json':'verbose_json');
      assert.equal(form.get('chunking_strategy'),diarize?'auto':null);
      assert.equal(form.get('timestamp_granularities[]'),diarize?null:'segment');
      assert.deepEqual(new Uint8Array(await (form.get('file') as Blob).arrayBuffer()),audio);
    } else if (protocol === 'gemini') {
      assert.equal(sent.headers.get('x-goog-api-key'),'fixture-access');
      assert.equal(url.pathname,'/v1beta/models/'+model+':generateContent');
      assert.equal((await sent.json()).contents[0].parts[1].inlineData.data,body);
    } else if (protocol === 'dashscope') {
      assert.equal(url.pathname,'/api/v1/services/aigc/multimodal-generation/generation');
      assert.equal(sent.headers.get('authorization'),'Bearer fixture-access');
      const data=await sent.json();
      assert.equal(data.model,model);
      assert.equal(data.input.messages[0].content[0].input_audio.data,'data:audio/wav;base64,'+body);
      assert.equal(data.parameters.format,'wav');
    } else if (protocol === 'volcengine') {
      assert.equal(url.pathname,'/api/v3/auc/bigmodel/recognize/flash');
      assert.equal(sent.headers.get('x-api-key'),'fixture-access');
      assert.equal(sent.headers.get('x-api-resource-id'),'volc.bigasr.auc_turbo');
      assert.equal(sent.headers.get('x-api-sequence'),'-1');
      const data=await sent.json();
      assert.equal(data.audio.data,body);
      assert.equal(data.request.show_utterances,true);
      assert.equal(data.request.enable_auto_lang,true);
    } else {
      assert.equal(url.pathname,'/v1/listen');
      assert.equal(sent.headers.get('authorization'),'Token fixture-access');
      assert.equal(url.searchParams.get('model'),model);
      assert.equal(url.searchParams.get('language'),'multi');
      assert.equal(url.searchParams.get('utterances'),'true');
      assert.deepEqual(new Uint8Array(await sent.arrayBuffer()),audio);
    }
  });
}

test('switching services isolates stored text and speech keys, and preserves a legacy inactive model', () => {
  let state = {...fixture};
  for (const id of ['gemini','dashscope','volcengine','deepgram','groq']) {
    state=selectSpeechProvider(state,id);
    assert.equal(speechProvider(state),id);
    assert.equal(speechConnection(state).apiKey,'');
    assert.equal(state.apiKey,'text-fixture');
    state.transcriptionApiKey=id+'-fixture';
  }
  for(const id of ['gemini','dashscope','volcengine','deepgram','groq']) {
    state = selectSpeechProvider(state,id);
    assert.equal(speechConnection(state).apiKey,id+'-fixture');
  }
  const back = selectSpeechProvider(selectSpeechProvider(state,'local'),'openai');
  assert.equal(back.transcriptionModel,'whisper-1');
  assert.equal(back.transcriptionApiKey,'speech-fixture');
  assert.equal(back.apiKey,fixture.apiKey);
  assert.doesNotMatch(exportModelProfiles([{...back,name:'fixture',id:'profile'}]),/apiKey|speechServices|-fixture/);
  assert.equal(fixture.transcriptionProvider,'local');
});

test('untimed, partial, non-finite and out-of-range provider results are not accepted as successful speech', () => {
  for(const id of ['dashscope','volcengine','deepgram'] as const) {
    assert.throws(()=>timedTranscript(id,{},2),/时间戳/);
    assert.throws(()=>timedTranscript(id,results[id],0.2),/时间戳/);
  }
  for (const item of [{...timings,sentence_end:false},{...timings,begin_time:NaN},{...timings,end_time:-1}]) {
    assert.throws(()=>timedTranscript('dashscope',{output:{sentence:item}},2),/时间戳/);
  }
  assert.throws(()=>timedTranscript('dashscope',{output:{sentence:timings,text:'Missing. Example.'}},2),/时间戳/);
});

test('new routes reject insecure origins, missing keys, bad provider status, and cancellation', async () => {
  for(const id of ['dashscope','volcengine','deepgram'] as const) {
    const preset=speechPresets[id];
    let calls=0;
    const args={baseUrl:preset.baseUrl,model:preset.models[0],audio,filename:'fixture.wav',duration:2.485,apiKey:'synthetic',
      fetchImpl:async()=>{calls++;return Response.json(results[id],{headers:{'X-Api-Status-Code':'45000001'}});}};
    for(const baseUrl of ['http://api.example.test','https://key@example.test','https://example.test?q=key']) {
      await assert.rejects(requestTimedTranscription(id,{...args,baseUrl}),/HTTPS|地址/);
    }
    await assert.rejects(requestTimedTranscription(id,{...args,apiKey:''}),/密钥/);
    await assert.rejects(requestTimedTranscription(id,{...args,signal:AbortSignal.abort()}),/abort/i);
    assert.equal(calls,0);
    if(id==='volcengine')await assert.rejects(requestTimedTranscription(id,args),/45000001/);
  }
  assert.match(modelResponseError(429,{error:{code:'insufficient_quota'}},'speech')!.message,/额度不足/);
  assert.match(modelResponseError(429,{error:{code:'rate_limit_exceeded'}},'speech')!.message,/过于频繁/);
});
