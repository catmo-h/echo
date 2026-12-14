import type { AppSettings, SpeechProtocol, SpeechService } from './types';
import { reusesTextService } from './model-settings';

interface Preset {
  name: string;
  region: '国内' | '国外';
  protocol: SpeechProtocol;
  baseUrl: string;
  models: readonly string[];
  hint?: string;
}

// Only list modes with sentence or word timing. Gemini estimates timings from audio.
export const speechPresets: Record<string, Preset> = {
  dashscope: {
    name: '阿里云百炼', region: '国内', protocol: 'dashscope', baseUrl: 'https://dashscope.aliyuncs.com/api/v1',
    models: ['qwen-audio-3.1-asr-flash', 'qwen-audio-3.0-asr-flash', 'fun-asr-flash-2026-06-15'],
    hint: '默认使用北京地域。可改用百炼业务空间的专属地址。'
  },
  volcengine: {
    name: '火山引擎 · 豆包', region: '国内', protocol: 'volcengine', baseUrl: 'https://openspeech.bytedance.com',
    models: ['volc.bigasr.auc_turbo'], hint: '录音文件识别极速版，使用豆包语音控制台的 API Key。'
  },
  groq: {
    name: 'Groq', region: '国外', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
    models: ['whisper-large-v3-turbo', 'whisper-large-v3'],
  },
  deepgram: {
    name: 'Deepgram', region: '国外', protocol: 'deepgram', baseUrl: 'https://api.deepgram.com/v1',
    models: ['nova-3'],
  },
  openai: {
    name: 'OpenAI', region: '国外', protocol: 'openai', baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-transcribe-diarize', 'whisper-1'],
    hint: 'OpenAI 计划于 2027 年 2 月 26 日停用这两个模型。'
  },
  gemini: {
    name: 'Google Gemini', region: '国外', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com',
    models: ['gemini-3.8-flash', 'gemini-3.5-flash-lite'],
    hint: '时间戳由 Gemini 估算，点句重听时可能有偏差。'
  },
};

export const protocolLabels: Record<SpeechProtocol, string> = {
  openai: 'OpenAI 兼容转写', gemini: 'Gemini 原生音频', dashscope: '百炼 DashScope',
  volcengine: '豆包录音文件极速版', deepgram: 'Deepgram 录音文件',
};

function savedConnection(form: AppSettings): SpeechService {
  return {protocol: form.transcriptionProtocol ?? 'openai', model: form.transcriptionModel, baseUrl: form.transcriptionBaseUrl ?? '',
    apiKey: form.transcriptionApiKey ?? '', reuse: reusesTextService(form)};
}

function match(service: SpeechService) {
  if (service.reuse) return 'custom';
  const address = service.baseUrl.trim().replace(/\/+$/, '');
  if (service.protocol === 'dashscope' && /^https:\/\/[\w-]+\.(?:cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com(?:\/api\/v1)?$/i.test(address)) return 'dashscope';
  return Object.keys(speechPresets).find(id => speechPresets[id].protocol === service.protocol && speechPresets[id].baseUrl === address) ?? 'custom';
}

export function speechProvider(form: AppSettings) {
  return form.transcriptionProvider === 'local' ? 'local' : match(savedConnection(form));
}

// Keep the active connection in the original fields for backwards compatibility.
// Only inactive service settings go in the encrypted per-provider map.
export function selectSpeechProvider(form: AppSettings, id: string): AppSettings {
  if (id === 'local') return {...form, transcriptionProvider: 'local'};
  const current = savedConnection(form);
  const previous = match(current);
  if (id === previous) return {...form, transcriptionProvider: 'api'};
  const preset = Object.hasOwn(speechPresets, id) ? speechPresets[id] : undefined;
  if (!preset && id !== 'custom') throw new Error('请选择有效的语音服务。');
  const saved = {...form.speechServices};
  if (current.baseUrl || current.apiKey || current.reuse || current.model) saved[previous] = current;
  const prior = saved[id];
  const next = prior && match(prior) === id ? prior : {
    baseUrl: preset?.baseUrl || '', apiKey: '', model: preset?.models[0] || '',
    protocol: preset?.protocol ?? 'openai', reuse: false,
  };
  delete saved[id];
  return {...form, speechServices: saved, transcriptionProvider: 'api', transcriptionBaseUrl: next.baseUrl,
    transcriptionApiKey: next.apiKey, transcriptionProtocol: next.protocol, transcriptionModel: next.model,
    reuseTextServiceForASR: next.reuse};
}
