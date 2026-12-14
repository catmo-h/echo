import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalStore } from '../src/main/store';
import { exportModelProfiles, importModelProfiles, pickModelSettings, speechConnection } from '../src/shared/model-settings';

const fakeCodec = { encrypt: (value: string) => Buffer.from(value).toString('base64'), decrypt: (value: string) => Buffer.from(value, 'base64').toString() };
function directory(t: test.TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'echo-settings-test-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  return path;
}

test('legacy inference applies only when a reuse preference has not been saved', t => {
  const folder = directory(t), file = join(folder, 'state.json');
  assert.equal(new LocalStore(folder).getSettings().reuseTextServiceForASR, false);
  const base = { apiBaseUrl: 'https://chat.example.test/v1', transcriptionProvider: 'api', encryptedApiKey: fakeCodec.encrypt('legacy-text-fixture') };
  writeFileSync(file, JSON.stringify({ settings: base }));
  const migrated = new LocalStore(folder, fakeCodec).getSettings();
  assert.equal(migrated.reuseTextServiceForASR, true);
  assert.equal(speechConnection(migrated).apiKey, 'legacy-text-fixture');
  writeFileSync(file, JSON.stringify({ settings: { ...base, transcriptionBaseUrl: 'https://voice.example.test/v1' } }));
  assert.equal(new LocalStore(folder, fakeCodec).getSettings().reuseTextServiceForASR, false);
  assert.equal(speechConnection({ ...migrated, reuseTextServiceForASR: false }).baseUrl, '');
});

test('profile switching survives restart and encrypts each service key, including inactive profiles', t => {
  const folder = directory(t), store = new LocalStore(folder, fakeCodec);
  const first = { id: 'first', name: '第一套', ...pickModelSettings(store.getSettings()), apiKey:'first-text-fixture',transcriptionApiKey:'first-speech-fixture' };
  const second = { id: 'second', name: '第二套', ...pickModelSettings(store.getSettings()), apiKey:'second-text-fixture',transcriptionApiKey:'second-speech-fixture', fallbackToLocalASR: true };
  store.saveSettings({ ...store.getSettings(), ...pickModelSettings(first), activeModelProfile: { id:first.id,name:first.name }, modelProfiles:[second] });
  const before = new LocalStore(folder, fakeCodec).getSettings();
  assert.equal(before.apiKey, first.apiKey);
  assert.deepEqual(before.modelProfiles?.[0], second);
  store.saveSettings({ ...before, ...pickModelSettings(second), activeModelProfile:{id:second.id,name:second.name},modelProfiles:[first] });
  const disk = readFileSync(join(folder, 'state.json'), 'utf8');
  for (const key of [first.apiKey,first.transcriptionApiKey,second.apiKey,second.transcriptionApiKey]) assert.ok(!disk.includes(key));
  const saved = new LocalStore(folder, fakeCodec).getSettings();
  assert.equal(saved.activeModelProfile?.id, 'second');
  assert.equal(saved.apiKey, second.apiKey);
  assert.equal(saved.fallbackToLocalASR, true);
  assert.equal(saved.modelProfiles?.[0].transcriptionApiKey, first.transcriptionApiKey);
  assert.throws(() => store.saveSettings({ ...saved, modelProfiles:[second] }), /重复模型配置标识/);
});

test('portable model files transfer allowlisted fields and do not transfer credentials', t => {
  const settings = new LocalStore(directory(t)).getSettings();
  const serialized = exportModelProfiles([{
    ...settings, id:'fixture', name:'备用', apiBaseUrl:'https://model.example.test/v1', apiKey:'text-private-fixture',
    transcriptionBaseUrl:'https://speech.example.test/v1?key=private-query-fixture', transcriptionApiKey:'asr-private-fixture', proxyUrl:'https://internal.host.test',
  } as typeof settings & { id: string; name: string }]);
  assert.doesNotMatch(serialized, /private|internal|apiKey|transcriptionApiKey/);
  const [clean] = importModelProfiles(serialized.replace('"name":', '"apiKey":"ignored-import-fixture","name":'));
  assert.equal(clean.apiKey, '');
  assert.equal(clean.transcriptionApiKey, '');
  assert.equal(clean.apiBaseUrl, 'https://model.example.test/v1');
  assert.equal(clean.transcriptionBaseUrl, '');
});
