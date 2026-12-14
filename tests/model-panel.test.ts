import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AIService } from '../src/main/ai';
import { listAvailableModels, testTextModel, textRequest } from '../src/main/model-service';
import { LocalStore } from '../src/main/store';
import { applyTextSettings, detachTextProvider, editTextConnection, exportModelProfiles, pickModelSettings, textConnection } from '../src/shared/model-settings';
import type { AppSettings, Caption, ModelPanelData } from '../src/shared/types';

function fixture(): AppSettings {
  const providers: ModelPanelData['providers'] = {
    claude: { baseUrl: 'https://question.example.test', apiKey: randomUUID(), model: 'q', apiStyle: 'anthropic' },
    custom: { baseUrl: 'https://subtitle.example.test/custom/v3', apiKey: randomUUID(), model: 's', apiStyle: 'exact' },
    local: { baseUrl: 'http://localhost:12345', apiKey: '', model: 'other', apiStyle: 'openai' },
  };
  return {
    apiBaseUrl: providers.local.baseUrl, apiKey: '', chatModel: 'other',
    modelPanel: { providers, defaultID: 'local', thinking: false, refinement: false, translationMode: 'polished',
      questions: { providerID: 'claude', model: 'q-override' }, subtitles: { providerID: 'custom', model: 's-override' } },
    transcriptionProvider: 'local', transcriptionModel: 'asr', whisperModel: 'local', whisperPath: '', proxyUrl: '', ffmpegPath: '', ytDlpPath: '',
  };
}
const row: Caption = { id: 'fixture', start: 1, end: 3, text: 'Test.', translation: '', source: 'automatic' };
const openai = (payload: unknown) => Response.json({ choices: [{ message: { content: JSON.stringify(payload) } }] });

test('provider credentials in active and inactive profiles are sealed, never exported, and recovered on restart', t => {
  const dir = mkdtempSync(join(tmpdir(), 'echo-panel-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const codec = { encrypt: (v: string) => Buffer.from(v).toString('base64'), decrypt: (v: string) => Buffer.from(v, 'base64').toString() };
  const current = fixture(), other = { id: 'other', name: '备用', ...pickModelSettings(fixture()) };
  const store = new LocalStore(dir, codec);
  store.saveSettings({ ...current, modelProfiles: [other] });
  const disk = readFileSync(join(dir, 'state.json'), 'utf8');
  const exported = exportModelProfiles([other, { id: 'active', name: '当前', ...current }]);
  assert.doesNotMatch(disk, /"modelPanel"|question\.example|subtitle\.example/);
  assert.doesNotMatch(exported, /modelPanel|apiKey|question\.example|subtitle\.example/);
  for (const panel of [current.modelPanel!, other.modelPanel!]) {
    for (const { apiKey } of Object.values(panel.providers)) if (apiKey) assert.ok(!(disk + exported).includes(apiKey));
  }
  const next = new LocalStore(dir, codec).getSettings();
  assert.deepEqual(next.modelPanel, current.modelPanel);
  assert.deepEqual(next.modelProfiles?.[0].modelPanel, other.modelPanel);
  const broken = fixture();
  broken.modelPanel!.questions!.providerID = 'missing';
  assert.throws(() => store.saveSettings(broken), /任务厂商/);
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), disk);
});

test('sheet commits only the selected text configuration without applying unrelated drafts', () => {
  const saved = fixture();
  const profile = { id: 'second', name: 'test', ...pickModelSettings(fixture()) };
  saved.modelProfiles = [profile];
  const patch = { apiBaseUrl: 'https://new.example.test', apiKey: randomUUID(), chatModel: 'new' };
  assert.equal(applyTextSettings(saved, { id: 'unsaved', name: '新' }, patch), null);
  const active = applyTextSettings(saved, undefined, patch)!;
  assert.equal(active.chatModel, 'new');
  assert.equal(active.transcriptionModel, saved.transcriptionModel);
  assert.equal(active.modelProfiles?.[0].chatModel, 'other');
  const changed = applyTextSettings(saved, profile, patch)!;
  assert.equal(changed.chatModel, 'other');
  assert.equal(changed.modelProfiles?.[0].chatModel, 'new');
  const manual = { ...saved, ...patch, modelPanel: detachTextProvider(saved) };
  assert.equal(textConnection(manual, 'questions').baseUrl, patch.apiBaseUrl);
  assert.equal(textConnection(manual, 'subtitles').model, 'new');
});

test('manual key replacement updates pinned models and changing services never forwards the old key', () => {
  const saved = fixture();
  saved.modelPanel!.questions = { providerID: 'local', model: 'pinned' };
  const key = randomUUID();
  const next = { ...saved, ...editTextConnection(saved, { apiKey: key }) };
  assert.equal(textConnection(next, 'questions').apiKey, key);
  const other = { ...next, ...editTextConnection(next, { apiBaseUrl: 'https://new.example.test/v1' }) };
  assert.equal(textConnection(other, 'questions').apiKey, '');
});

test('question and caption requests use independent model IDs, URLs, protocols and credentials', async t => {
  const settings = fixture(), { providers } = settings.modelPanel!;
  const ai = new AIService(() => settings);
  let requests = 0;
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body)), headers = new Headers(options.headers);
    requests++;
    if (requests === 1) {
      assert.equal(String(url), 'https://question.example.test/v1/messages');
      assert.equal(headers.get('x-api-key'), providers.claude.apiKey);
      assert.ok(!headers.has('authorization'));
      assert.equal(body.model, 'q-override');
      assert.match(body.system, /精听老师/);
      return Response.json({ content: [{ type: 'text', text: JSON.stringify({ translation: '测试', explanation: '示例' }) }] });
    }
    assert.equal(String(url), 'https://subtitle.example.test/custom/v3/chat/completions');
    assert.equal(headers.get('authorization'), 'Bearer ' + providers.custom.apiKey);
    assert.ok(!headers.has('x-api-key'));
    assert.equal(body.model, 's-override');
    assert.match(body.messages[0].content, /统一术语/);
    return openai({ translation: '测试' });
  });
  assert.equal((await ai.explain(row, '')).explanation, '示例');
  assert.equal(await ai.translate(row.text), '测试');
  assert.equal(requests, 2);
});

test('list and test use Anthropic auth and message format, while exact paths skip automatic v1', async t => {
  const providers = fixture().modelPanel!.providers;
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, options: RequestInit) => {
    urls.push(url.pathname);
    if (url.hostname === 'question.example.test') assert.equal(new Headers(options.headers).get('x-api-key'), providers.claude.apiKey);
    if (url.pathname.endsWith('/models')) return Response.json({ data: [{ id: 'fixture' }] });
    return Response.json({ content: [{ type: 'text', text: 'OK' }] });
  });
  assert.deepEqual(await listAvailableModels(providers.claude), ['fixture']);
  await testTextModel(providers.claude);
  await listAvailableModels(providers.custom);
  assert.deepEqual(urls, ['/v1/models', '/v1/messages', '/custom/v3/models']);
  await assert.rejects(listAvailableModels({ ...providers.custom, apiStyle: 'unknown' }), /接口类型/);
  await assert.rejects(testTextModel({ ...providers.custom, baseUrl: 'http://remote.example.test' }), /HTTPS/);
});

test('thinking option is scoped to the official DeepSeek API', () => {
  const config = { ...fixture().modelPanel!.providers.custom, baseUrl: 'https://api.deepseek.com' };
  for (const on of [false, true]) {
    const request = textRequest(config, 'test', 'system', on);
    assert.equal(JSON.parse(request.body).thinking.type, on ? 'enabled' : 'disabled');
    assert.equal(request.endpoint, 'https://api.deepseek.com/chat/completions');
  }
  assert.ok(!JSON.parse(textRequest({ ...config, baseUrl: 'https://other.example.test' }, 'test', 'system', true).body).thinking);
});

test('optional context review keeps timing and falls back to initial translation on bad output', async t => {
  const settings = fixture(), ai = new AIService(() => settings);
  settings.modelPanel!.refinement = true;
  let count = 0;
  t.mock.method(globalThis, 'fetch', async (_url: string, options: RequestInit) => {
    const message = JSON.parse(String(options.body)).messages[1];
    const data = JSON.parse(message.content);
    count++;
    if (count % 2 === 1) return openai({ items: [{ id: row.id, translation: '初译' }] });
    assert.equal(data.items[0].translation, '初译');
    return openai({ items: [{ id: count === 2 ? row.id : 'invalid', translation: '精修' }] });
  });
  assert.deepEqual(await ai.translateBatch([row]), [{ ...row, translation: '精修' }]);
  assert.deepEqual(await ai.translateBatch([row]), [{ ...row, translation: '初译' }]);
  assert.equal(count, 4);
});

test('cancelling during optional review never publishes a late translation', async t => {
  const settings = fixture(), ai = new AIService(() => settings);
  settings.modelPanel!.refinement = true;
  const controller = new AbortController();
  let count = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    if (++count === 2) controller.abort();
    return openai({ items: [{ id: row.id, translation: '测试' }] });
  });
  await assert.rejects(ai.translateBatch([row], controller.signal));
  assert.equal(count, 2);
});
