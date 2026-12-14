import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { LocalModelDetection, ModelProbeResult } from '../shared/types';
import { apiEndpoint, validateModelConnection } from '../main/model-service';
import { isSpeechProtocol } from '../shared/types';
import { transcribeGemini } from '../main/online-asr';
import { requestTimedTranscription } from '../main/speech-providers';
import { parseCaptionText } from '../main/caption-normalization';
import sample from '../main/assets/speech-connection-test.wav';

async function isListening(url: URL, port: number): Promise<boolean> {
  return new Promise(resolve => {
    const socket = createConnection({ host: url.hostname.replace(/^\[|\]$/g, ''), port });
    const finish = (connected: boolean) => { socket.destroy(); resolve(connected); };
    socket.setTimeout(1_500);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
  });
}

export async function detectLocalProvider(): Promise<LocalModelDetection> {
  let port = 3425;
  try {
    const config = JSON.parse(await readFile(join(homedir(), '.config/magpie/settings.json'), 'utf8'));
    if (Number.isInteger(config.port) && config.port > 0 && config.port < 65_536) port = config.port;
  } catch { /* Magpie can run with its default configuration. */ }
  const address = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(`${address}/api/hello`, { signal: AbortSignal.timeout(2_000), redirect: 'error' });
    if (response.ok && (await response.json())?.name === 'magpie') return { provider: 'Magpie', port, baseUrl: `${address}/v1`, apiKey: 'magpie-echo' };
    await response.body?.cancel().catch(() => {});
  } catch { /* Check the configured Claude proxy next. */ }

  try {
    const { env } = JSON.parse(await readFile(join(homedir(), '.claude', 'settings.json'), 'utf8'));
    const baseUrl = typeof env?.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL.trim() : '';
    const url = new URL(apiEndpoint(baseUrl, 'chat/completions'));
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    if (['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && await isListening(url, port)) {
      const apiKey = typeof env.ANTHROPIC_AUTH_TOKEN === 'string' ? env.ANTHROPIC_AUTH_TOKEN : typeof env.ANTHROPIC_API_KEY === 'string' ? env.ANTHROPIC_API_KEY : '';
      return { provider: 'Claude 代理', port, baseUrl, apiKey };
    }
  } catch { /* Unavailable or invalid Claude configuration. */ }
  throw new Error('未检测到运行中的本机 Magpie 或 Claude 代理，请确认本机服务已启动。');
}

export async function testSpeechModel(input: unknown, protocol: unknown): Promise<ModelProbeResult> {
  if (!isSpeechProtocol(protocol)) throw new Error('语音识别服务类型无效。');
  const connection = validateModelConnection(input, true);
  // This 2.485-second synthetic sentence is the only audio sent by the settings probe.
  const options = { ...connection, audio: sample, duration: 2.485, language: 'en' as const, timeoutMs: 25_000 };
  const started = performance.now();
  const captions = protocol === 'gemini' ? await transcribeGemini(options) :
    parseCaptionText(JSON.stringify(await requestTimedTranscription(protocol, { ...options, filename: 'echo-speech-connection-test.wav' })), 'automatic');
  if (!captions.length || captions.some(caption => caption.start < 0 || caption.end > options.duration + 0.25)) {
    throw new Error('语音服务未能从测试音频返回有效的时间戳，请检查模型的转写能力。');
  }
  return { latencyMs: Math.round(performance.now() - started) };
}
