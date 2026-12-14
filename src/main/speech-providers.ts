import { randomUUID } from 'node:crypto';
import type { SpeechProtocol } from '../shared/types';
import { requestModelJSON, modelResponseError } from './model-service';
import { requestOpenAITranscription, speechBaseURL, type SpeechRequestOptions } from './online-asr';

type NativeAPI = Exclude<SpeechProtocol, 'openai' | 'gemini'>;
type RecordData = Record<string, unknown>;
const record = (value: unknown): RecordData => value && typeof value === 'object' ? value as RecordData : {};
const string = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const number = (value: unknown) => typeof value === 'number' ? value : NaN;
const first = (value: unknown) => Array.isArray(value) ? record(value[0]) : {};
const invalid = () => new Error('在线识别未返回有效的字幕时间戳，请检查识别模型和服务地址。');

// DashScope and Volcengine report milliseconds. Deepgram reports fractional seconds.
// Keep real word timings when present, leaving untimed text to the existing normalizer.
export function timedTranscript(protocol: NativeAPI, payload: unknown, duration: number) {
  const root = record(payload);
  const deepgram = protocol === 'deepgram';
  const dash = protocol === 'dashscope';
  const data = record(dash ? root.output : deepgram ? root.results : root.result);
  const rows = dash ? data.sentences ?? (data.sentence ? [data.sentence] : undefined) : data.utterances;
  if (!Array.isArray(rows) || rows.length > 5000) throw invalid();
  const startField = deepgram ? 'start' : dash ? 'begin_time' : 'start_time';
  const factor = deepgram ? 1 : 1000;
  const span = (item: RecordData) => ({
    start: number(item[startField]) / factor,
    end: number(item[deepgram ? 'end' : 'end_time']) / factor,
  });
  const segments = rows.map(raw => {
    const row = record(raw);
    const {start, end} = span(row);
    const text = string(deepgram ? row.transcript : row.text);
    if (!text || row.sentence_end === false || !(start >= 0 && end > start && end <= duration + 0.25)) throw invalid();
    const words = Array.isArray(row.words) ? row.words.flatMap(rawWord => {
      const item = record(rawWord);
      const word = deepgram ? string(item.punctuated_word) || string(item.word) : string(item.text) + string(item.punctuation);
      const times = span(item);
      return word && times.start >= start && times.end > times.start && times.end <= end ? [{word, ...times}] : [];
    }) : [];
    return {start, end, text, ...(words.length ? {words} : {})};
  });
  // Do not silently accept just the last sentence of a longer transcript.
  const full = deepgram ? string(first(first(data.channels).alternatives).transcript) : string(data.text);
  if (!segments.length && full) throw invalid();
  if (dash && full) {
    const normalize = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const content = normalize(segments.map(item => item.text).join(''));
    const expected = normalize(full);
    if (expected.length > content.length && expected.endsWith(content)) throw invalid();
  }
  return {segments};
}

type Part = SpeechRequestOptions & {filename: string};

export async function requestTimedTranscription(protocol: Exclude<SpeechProtocol, 'gemini'>, options: Part): Promise<unknown> {
  options.signal?.throwIfAborted();
  if (protocol === 'openai') return requestOpenAITranscription(options);
  const {baseUrl, apiKey, audio, model, language, signal, fetchImpl, duration} = options;
  const url = speechBaseURL(baseUrl);
  if (!apiKey.trim()) throw new Error('请填写语音识别密钥。');
  if (!model.trim()) throw new Error('请选择语音识别模型。');
  if (!audio.length || audio.length > 14_000_000 || !Number.isFinite(duration) || duration <= 0) throw new Error('语音片段大小或时长无效。');
  const prefix = url.pathname.replace(/\/+$/, '');
  const request = {model, signal, fetchImpl, timeoutMs: options.timeoutMs ?? 90_000};
  let payload: unknown;
  if (protocol === 'deepgram') {
    url.pathname = prefix.replace(/\/v1$/, '') + '/v1/listen';
    url.search = new URLSearchParams({model, language: language && language !== 'auto' ? language : 'multi', utterances: 'true', punctuate: 'true'}).toString();
    payload = await requestModelJSON(url, {
      method: 'POST', headers: {Authorization: 'Token ' + apiKey, 'Content-Type': 'audio/wav'}, body: Buffer.from(audio),
    }, 'speech', request);
  } else if (protocol === 'dashscope') {
    url.pathname = prefix.replace(/\/api\/v1$/, '') + '/api/v1/services/aigc/multimodal-generation/generation';
    const data = 'data:audio/wav;base64,' + Buffer.from(audio).toString('base64');
    const body = {
      model, input: {messages: [{role: 'user', content: [{type: 'input_audio', input_audio: {data}}]}]},
      parameters: {format: 'wav', sample_rate: '16000', ...(language && language !== 'auto' && model.startsWith('qwen-audio-') ? {language_hints: [language]} : {})},
    };
    payload = await requestModelJSON(url, {
      method: 'POST', headers: {Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', 'X-DashScope-SSE': 'disable'},
      body: JSON.stringify(body),
    }, 'speech', request);
    if (record(payload).code && !record(payload).output) throw modelResponseError(400, payload, 'speech', model);
  } else {
    if (protocol !== 'volcengine' || model !== 'volc.bigasr.auc_turbo') throw new Error('请选择豆包录音文件识别极速版。');
    url.pathname = prefix + '/api/v3/auc/bigmodel/recognize/flash';
    const lang = language === 'en' ? 'en-US' : language === 'ja' ? 'ja-JP' : undefined;
    const body = {
      user: {uid: 'echo'}, audio: {data: Buffer.from(audio).toString('base64'), format: 'wav', language: lang},
      request: {model_name: 'bigmodel', show_utterances: true, enable_punc: true, enable_auto_lang: !lang},
    };
    payload = await requestModelJSON(url, {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Api-Key': apiKey, 'X-Api-Resource-Id': model,
        'X-Api-Request-Id': randomUUID(), 'X-Api-Sequence': '-1'}, body: JSON.stringify(body),
    }, 'speech', {...request, checkHeaders(headers) {
      const status = headers.get('X-Api-Status-Code');
      if (status && status !== '20000000') throw new Error('豆包识别失败，请检查极速版权限和音频。' + (/^\d{8}$/.test(status) ? '错误码 ' + status : ''));
    }});
  }
  signal?.throwIfAborted();
  return timedTranscript(protocol, payload, duration);
}
