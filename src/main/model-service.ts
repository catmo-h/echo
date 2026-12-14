import type { ModelConnection, ModelProbeResult, TextAPI } from '../shared/types';
export function apiEndpoint(base:string, suffix:string, style: TextAPI = 'openai'):string {
  const u=new URL(base);
  if(u.username || u.password || u.search || u.hash) throw new Error('模型服务地址不能包含用户名、密码或查询参数。');
  const local=['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if(u.protocol!=='https:' && !(u.protocol==='http:'&&local)) throw new Error('远程模型服务需要 HTTPS；本机服务可使用 HTTP。');
  let pathname=u.pathname.replace(/\/+$/,'');
  const deepSeekRoot = u.origin === 'https://api.deepseek.com' && !pathname;
  if(style!=='exact' && !(style==='openai' && deepSeekRoot) && !pathname.endsWith('/v1'))pathname+='/v1';
  u.pathname=pathname+'/'+suffix;
  return u.toString();
}

const MAX_REPLY_BYTES = 4_000_000;
export type ModelRequestKind = 'models' | 'text' | 'speech' | 'gemini';

export function validateModelConnection(value: unknown, needsModel: true): ModelConnection;
export function validateModelConnection(value: unknown, needsModel: false): Omit<ModelConnection, 'model'>;
export function validateModelConnection(value: unknown, needsModel: boolean) {
  const { baseUrl, apiKey, model, apiStyle } = (value ?? {}) as Partial<ModelConnection>;
  if (apiStyle !== undefined && !['openai', 'anthropic', 'exact'].includes(apiStyle)) throw new Error('模型接口类型无效。');
  if (typeof baseUrl !== 'string' || !baseUrl.trim() || baseUrl.length > 4096) throw new Error('请填写有效的服务地址。');
  if (typeof apiKey !== 'string' || apiKey.length > 16384 || /[^\x20-\x7e\x80-\xff]/.test(apiKey)) throw new Error('API 密钥格式无效。');
  if (needsModel && (typeof model !== 'string' || !model.trim() || model.length > 4096 || /[\x00-\x1f\x7f]/.test(model))) throw new Error('请填写或选择有效的模型名称。');
  return { baseUrl: baseUrl.trim(), apiKey, ...(apiStyle ? { apiStyle } : {}), ...(needsModel && typeof model === 'string' ? { model: model.trim() } : {}) };
}

export async function readModelReply(response: Response): Promise<unknown> {
  if (!response.body) throw new Error('服务返回了无法读取的响应。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = '';
  try {
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
      bytes += chunk.value.byteLength;
      if (bytes > MAX_REPLY_BYTES) throw new Error('服务响应超过大小限制。');
      text += decoder.decode(chunk.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function modelResponseError(status: number, payload: unknown, kind: ModelRequestKind, model = ''): Error | undefined {
  const error = (payload as { error?: unknown } | null)?.error;
  if (status >= 200 && status < 300 && !error) return;
  const detail = (error || payload) as { code?: unknown; type?: unknown; status?: unknown; message?: unknown } | null;
  const code = [detail?.code, detail?.type, detail?.status].filter(x => typeof x === 'string').join(' ');
  const message = typeof detail?.message === 'string' ? detail.message : typeof error === 'string' ? error : '';
  const online = kind === 'speech' || kind === 'gemini';
  if (status === 401 || status === 403 || /invalid_api_key|unauthenticated|permission_denied/i.test(code)) {
    return new Error(`${online ? '在线识别服务验证失败。' : '模型服务验证失败。'}API 密钥无效或未授权，请检查密钥配置。`);
  }
  const unavailable = /model[_ -]?(?:not[_ -]?found|not[_ -]?available|not[_ -]?exist|not[_ -]?supported|unavailable|unknown)|(?:invalid|unknown|unsupported)[_ -]?model/i.test(code) ||
    /\bmodel\b[\s\S]{0,260}\b(?:not found|does not exist|not (?:available|supported)|unknown|unavailable)\b|(?:unknown|invalid|unsupported)\s+model|模型.{0,40}(?:不存在|不可用|未找到)/i.test(message);
  const modelLabel = Array.from(model).slice(0, 180).join('');
  if (kind !== 'models' && (unavailable || status === 404 && kind === 'text')) {
    return new Error(`网关未找到模型「${modelLabel}」，请检查模型名称拼写或确认账号已开通该模型权限。`);
  }
  if (kind === 'models' && (status === 404 || status === 405 || status === 501)) return new Error('此服务不提供模型列表，可以手动填写模型名称。');
  if (online && (status === 404 || status === 405)) {
    const endpoint = kind === 'gemini' ? 'Gemini 原生音频识别接口' : '语音转写接口';
    return new Error(`此服务不支持${kind === 'gemini' ? ' ' : ''}${endpoint}，或模型「${modelLabel}」在此接口不可用。`);
  }
  if (online && /insufficient_quota|quota_exceeded|billing_hard_limit|balance_not_enough/i.test(code)) return new Error('在线识别额度不足，请检查服务商账户余额或更换服务。');
  if (online && /rate_limit|throttl|too_many_requests/i.test(code)) return new Error('在线识别请求过于频繁，请稍后重试。');
  if (status === 429 || /resource_exhausted|rate_limit/i.test(code)) return new Error('服务暂时繁忙或额度不足，请稍后重试。');
  return new Error(status >= 400 ? `服务请求失败（HTTP ${status}），请稍后重试。` : '服务返回了错误，请检查此模型的服务配置。');
}

export async function requestModelJSON(endpoint: URL | string, init: RequestInit, kind: ModelRequestKind, options: {
  model?: string; signal?: AbortSignal; timeoutMs: number; fetchImpl?: typeof fetch; checkHeaders?(headers: Headers): void;
}): Promise<unknown> {
  const address = new URL(endpoint);
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const connectionError = () => {
    options.signal?.throwIfAborted();
    if (timeout.aborted) return new Error(`连接服务地址（${address.host}）超时，请检查服务是否已启动及网络是否可用。`);
    const hint = ['127.0.0.1', 'localhost', '[::1]'].includes(address.hostname) ? '请确认本机模型服务或代理已启动。' : '请检查网络和服务地址。';
    return new Error(`无法连接到服务地址（${address.host}），${hint}`);
  };
  let response: Response;
  try { response = await (options.fetchImpl || fetch)(address, { ...init, signal, redirect: 'error' }); }
  catch { throw connectionError(); }
  let payload: unknown;
  try { payload = await readModelReply(response); }
  catch {
    if (signal.aborted) throw connectionError();
    if (response.ok) throw new Error('服务返回了无法读取的响应，请检查接口地址。');
  }
  options.signal?.throwIfAborted();
  if (response.ok) options.checkHeaders?.(response.headers);
  const error = modelResponseError(response.status, payload, kind, options.model);
  if (error) throw error;
  return payload;
}

function auth(apiKey: string, style?: TextAPI): Record<string, string> {
  if (style === 'anthropic') return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

export function textRequest(connection: ModelConnection, user: string, system?: string, thinking?: boolean) {
  const { baseUrl, apiKey, model, apiStyle } = connection;
  const anthropic = apiStyle === 'anthropic';
  const endpoint = apiEndpoint(baseUrl, anthropic ? 'messages' : 'chat/completions', apiStyle);
  const headers = { ...auth(apiKey, apiStyle), 'Content-Type': 'application/json' };
  const message = { role: 'user', content: user };
  const deepSeek = new URL(endpoint).origin === 'https://api.deepseek.com';
  const payload = anthropic
    ? { model, stream: false, system, max_tokens: system ? 8192 : 64, messages: [message] }
    : { model, stream: false, messages: system ? [{ role: 'system', content: system }, message] : [message],
        ...(deepSeek && thinking !== undefined ? { thinking: { type: thinking ? 'enabled' : 'disabled' } } :
          system && !apiStyle ? { temperature: 0.2 } : {}) };
  return { endpoint, headers, body: JSON.stringify(payload), model, apiStyle };
}

export function textReply(value: unknown, style?: TextAPI): string | undefined {
  const data = value as { choices?: { message?: { content?: unknown } }[]; content?: { type?: string; text?: string }[] } | null;
  if (style === 'anthropic') {
    if (!Array.isArray(data?.content)) return undefined;
    return data.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('');
  }
  const content = data?.choices?.[0]?.message?.content;
  return typeof content === 'string' ? content : undefined;
}

export async function listAvailableModels(input: unknown): Promise<string[]> {
  const {baseUrl,apiKey,apiStyle} = validateModelConnection(input, false);
  const result = await requestModelJSON(apiEndpoint(baseUrl, 'models', apiStyle), { headers: auth(apiKey, apiStyle) }, 'models', { timeoutMs: 12_000 });
  const data = (result as { data?: unknown } | null)?.data;
  if (!Array.isArray(data)) throw new Error('此服务未返回可用的模型列表，可以手动填写模型名称。');
  const ids = data.map(item => (item as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && !!id.trim() && id.length <= 500 && !/[\x00-\x1f\x7f]/.test(id));
  return [...new Set(ids)].slice(0, 5000).sort((a,b) => a.localeCompare(b));
}

export async function testTextModel(input: unknown): Promise<ModelProbeResult> {
  const connection = validateModelConnection(input, true);
  const { endpoint, headers, body, model, apiStyle } = textRequest(connection, 'Reply with the single word OK.', undefined, false);
  const started = performance.now();
  const response = await requestModelJSON(endpoint, { method: 'POST', headers, body }, 'text', { model, timeoutMs: 20_000 });
  const content = textReply(response, apiStyle);
  if (typeof content !== 'string' || !content.trim()) throw new Error('模型未返回有效的对话内容，请检查模型和服务接口。');
  return { latencyMs: Math.round(performance.now() - started) };
}
