import { isSpeechProtocol } from './types';
import type { AppSettings, ModelConnection, ModelProfile, ModelProfileName, ModelSettings, TextModelSettings } from './types';

export const defaultModelProfile: ModelProfileName = { id: 'default', name: '默认配置' };
export const maxModelProfiles = 20;

/** Commit just the selected profile's text settings, leaving unrelated form drafts untouched. */
export function applyTextSettings(saved: AppSettings, target: ModelProfileName | undefined, patch: TextModelSettings): AppSettings | null {
  const id = (target ?? defaultModelProfile).id;
  if ((saved.activeModelProfile ?? defaultModelProfile).id === id) return { ...saved, ...patch };
  if (!saved.modelProfiles?.some(profile => profile.id === id)) return null;
  return { ...saved, modelProfiles: saved.modelProfiles.map(profile => profile.id === id ? { ...profile, ...patch } : profile) };
}

export function textConnection(settings: TextModelSettings, task?: 'questions' | 'subtitles'): ModelConnection {
  const { apiBaseUrl: baseUrl, apiKey, chatModel: model, modelPanel } = settings;
  const choice = task && modelPanel?.[task];
  if (choice && modelPanel && Object.hasOwn(modelPanel.providers, choice.providerID)) {
    return { ...modelPanel.providers[choice.providerID], model: choice.model };
  }
  const current = modelPanel?.defaultID && modelPanel.providers[modelPanel.defaultID];
  return { baseUrl, apiKey, model, ...(current && current.baseUrl === baseUrl ? { apiStyle: current.apiStyle } : {}) };
}

// A manual connection change must not keep routing requests to the old service.
export function detachTextProvider(settings: TextModelSettings) {
  if (!settings.modelPanel) return undefined;
  const { defaultID, questions, subtitles, ...rest } = settings.modelPanel;
  return rest;
}

// The manual editor and role-specific selectors must share the same saved key.
export function editTextConnection(settings: TextModelSettings, patch: Partial<TextModelSettings>): Partial<TextModelSettings> {
  if (patch.apiBaseUrl !== undefined && patch.apiBaseUrl !== settings.apiBaseUrl) {
    return { apiKey: '', modelPanel: detachTextProvider(settings), ...patch };
  }
  const panel = settings.modelPanel, id = panel?.defaultID;
  if (!id || !panel?.providers[id]) return patch;
  const current = panel.providers[id];
  const provider = { ...current, apiKey: patch.apiKey ?? settings.apiKey, model: patch.chatModel ?? settings.chatModel };
  return { ...patch, modelPanel: { ...panel, providers: { ...panel.providers, [id]: provider } } };
}

export function reusesTextService(settings: ModelSettings): boolean {
  return settings.reuseTextServiceForASR ?? !settings.transcriptionBaseUrl?.trim();
}

export function speechConnection(settings: ModelSettings): ModelConnection {
  return {
    baseUrl: (reusesTextService(settings) ? settings.apiBaseUrl : settings.transcriptionBaseUrl || '').trim(),
    apiKey: reusesTextService(settings) ? settings.apiKey : settings.transcriptionApiKey || '',
    model: settings.transcriptionModel.trim(),
  };
}

export function pickModelSettings(settings: ModelSettings): ModelSettings {
  return {
    apiBaseUrl: settings.apiBaseUrl,
    apiKey: settings.apiKey,
    chatModel: settings.chatModel,
    ...(settings.modelPanel ? { modelPanel: settings.modelPanel } : {}),
    ...(settings.speechServices ? { speechServices: settings.speechServices } : {}),
    transcriptionProvider: settings.transcriptionProvider,
    transcriptionModel: settings.transcriptionModel,
    transcriptionProtocol: settings.transcriptionProtocol || 'openai',
    transcriptionBaseUrl: settings.transcriptionBaseUrl || '',
    transcriptionApiKey: settings.transcriptionApiKey || '',
    reuseTextServiceForASR: reusesTextService(settings),
    fallbackToLocalASR: settings.fallbackToLocalASR ?? false,
  };
}

function portableAddress(base: string | undefined): string {
  if (!base) return '';
  try {
    const url = new URL(base);
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if ((url.protocol === 'https:' || (local && url.protocol === 'http:')) && !url.username && !url.password && !url.search && !url.hash) return url.toString();
  } catch { /* Leave invalid addresses blank on transfer. */ }
  return '';
}

export function exportModelProfiles(profiles: ModelProfile[]): string {
  return JSON.stringify({ version: 1, profiles: profiles.map(profile => {
    const { apiKey, transcriptionApiKey, modelPanel, speechServices, ...settings } = pickModelSettings(profile);
    return {
      name: profile.name, ...settings,
      apiBaseUrl: portableAddress(settings.apiBaseUrl),
      transcriptionBaseUrl: portableAddress(settings.transcriptionBaseUrl),
    };
  }) }, null, 2);
}

export function importModelProfiles(content: string): Omit<ModelProfile, 'id'>[] {
  const invalid = () => new Error('无法导入模型配置。请选择由 Echo 导出的配置文件。');
  let file: unknown;
  try { file = JSON.parse(content); } catch { throw invalid(); }
  const data = file as { version?: unknown; profiles?: unknown } | null;
  if (data?.version !== 1 || !Array.isArray(data.profiles) || !data.profiles.length || data.profiles.length > maxModelProfiles) throw invalid();
  return data.profiles.map(value => {
    if (!value || typeof value !== 'object') throw invalid();
    const { name, apiBaseUrl, chatModel, transcriptionBaseUrl, transcriptionModel, transcriptionProvider, transcriptionProtocol, reuseTextServiceForASR, fallbackToLocalASR } = value;
    if (typeof name !== 'string' || !name.trim() || name.length > 80 || [name, apiBaseUrl, chatModel, transcriptionBaseUrl, transcriptionModel].some(field => typeof field !== 'string' || field.length > 4096 || field.includes('\0')) ||
      !['api', 'local'].includes(transcriptionProvider) || !isSpeechProtocol(transcriptionProtocol) ||
      typeof reuseTextServiceForASR !== 'boolean' || typeof fallbackToLocalASR !== 'boolean') throw invalid();
    return {
      name: name.trim(), apiBaseUrl: portableAddress(apiBaseUrl), apiKey: '', chatModel, transcriptionModel,
      transcriptionBaseUrl: portableAddress(transcriptionBaseUrl), transcriptionApiKey: '', transcriptionProvider,
      transcriptionProtocol, reuseTextServiceForASR, fallbackToLocalASR,
    };
  });
}
