import { useEffect, useRef, useState } from 'react';
import { Check, Loader2 } from 'lucide-react';
import { speechProtocols, type AppSettings, type SpeechProtocol } from '../shared/types';
import { reusesTextService, speechConnection } from '../shared/model-settings';
import { protocolLabels, selectSpeechProvider, speechPresets, speechProvider } from '../shared/speech-models';
import { Dialog } from './Dialogs';

export function speechSummary(settings: AppSettings) {
  const prefix = '没有字幕时自动识别视频声音 · ';
  if (settings.transcriptionProvider === 'local') {
    const model = settings.whisperModel.trim() || 'tiny.en';
    return prefix + '本地模型 ' + (model.split('/').filter(Boolean).at(-1) || model);
  }
  const vendor = speechPresets[speechProvider(settings)]?.name || '在线模型';
  return prefix + vendor + ' ' + (settings.transcriptionModel || '待配置');
}

function validAddress(base: string) {
  try {
    const url = new URL(base);
    if (url.username || url.password || url.search || url.hash || base.includes('\\')) return false;
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname));
  } catch { return false; }
}

function localHint(form: AppSettings) {
  if (form.whisperPath) return '使用自定义识别程序时，请填写模型文件的绝对路径。';
  const model = form.whisperModel.trim() || 'tiny.en';
  if (model === 'tiny.en') return '内置 Whisper。YouTube 使用英语模型 tiny.en，Bilibili 和腾讯视频自动使用多语种模型 tiny。';
  if (model === 'tiny') return '内置 Whisper 多语种模型，可识别英语、日语等语言。';
  return '可填写 Whisper 模型名称或模型目录。未内置的模型在首次使用时需要下载。';
}

interface SpeechProps {
  form: AppSettings;
  onApply(value: AppSettings): void;
  onClose(): void;
}

export function SpeechSettings({form, onApply, onClose}: SpeechProps) {
  const [draft, setDraft] = useState(form);
  const [service, setService] = useState(() => speechProvider(form));
  const [feedback, setFeedback] = useState<{type: 'working' | 'error' | 'success'; message: string}>();
  const request = useRef(0);
  useEffect(() => () => { request.current++; }, []);
  const online = draft.transcriptionProvider === 'api';
  const preset = speechPresets[service];
  const custom = service === 'custom';
  const reuse = reusesTextService(draft);
  const speech = speechConnection(draft);
  const protocol = draft.transcriptionProtocol || 'openai';
  const update = (patch: Partial<AppSettings>) => {
    request.current++;
    setFeedback(undefined);
    setDraft({...draft, ...patch});
  };
  const changeService = (id: string) => {
    setService(id);
    update(selectSpeechProvider(draft, id));
  };
  const validate = () => {
    const message = !validAddress(speech.baseUrl)
      ? reuse ? '请先在「管理模型」中配置可用的服务地址。' : '请填写有效的 HTTPS 服务地址。本机地址可以使用 HTTP。'
      : !speech.model ? '请填写语音识别模型名称。'
      : !speech.apiKey.trim() && (preset || protocol !== 'openai') ? '请填写语音识别密钥。' : '';
    if (message) setFeedback({type: 'error', message});
    return !message;
  };
  const test = async () => {
    if (!validate()) return;
    const id = ++request.current;
    setFeedback({type: 'working', message: '正在检查转写和时间戳…'});
    try {
      const result = await window.tingju.testSpeechModel(speech, protocol);
      if (id === request.current) setFeedback({type: 'success', message: '已连通 · ' + result.latencyMs + ' ms，已收到带时间戳的转写'});
    } catch (error) {
      if (id === request.current) setFeedback({type: 'error', message: error instanceof Error ? error.message : '语音识别测试失败，请重试。'});
    }
  };
  const apply = () => {
    if (online && !validate()) return;
    onApply({...draft, whisperModel: draft.whisperModel.trim() || 'tiny.en',
      transcriptionModel: draft.transcriptionModel.trim(), transcriptionBaseUrl: draft.transcriptionBaseUrl?.trim()});
  };
  const working = feedback?.type === 'working';
  return <Dialog title="设置语音识别" onClose={onClose} wide>
    <div className="dialog-form speech-settings">
      <div className="form-grid">
        <label className={preset ? '' : 'wide'}>识别服务
          <select aria-label="识别服务" value={service} onChange={e => changeService(e.target.value)}>
            <option value="local">{draft.whisperPath ? '本地识别程序' : '本地 Whisper'}</option>
            {(['国内', '国外'] as const).map(region => <optgroup key={region} label={region + '在线服务'}>
              {Object.entries(speechPresets).filter(([, item]) => item.region === region)
                .map(([id, item]) => <option key={id} value={id}>{item.name}</option>)}
            </optgroup>)}
            <option value="custom">自定义在线服务</option>
          </select>
        </label>
        {preset && <label>语音识别模型
          <select aria-label="语音识别模型" value={draft.transcriptionModel} onChange={e => update({transcriptionModel: e.target.value})}>
            {!preset.models.includes(draft.transcriptionModel) && <option value={draft.transcriptionModel}>{draft.transcriptionModel || '请选择模型'}</option>}
            {preset.models.map(model => <option value={model} key={model}>{model}</option>)}
          </select>
        </label>}
        {custom && <>
          <label>接口类型<select aria-label="接口类型" value={protocol}
            onChange={e => update({transcriptionProtocol: e.target.value as SpeechProtocol, transcriptionModel: ''})}>
            {speechProtocols.map(id => <option key={id} value={id}>{protocolLabels[id]}</option>)}
          </select></label>
          <label>语音识别模型<input value={draft.transcriptionModel} placeholder="填写支持时间戳的模型 ID" spellCheck={false}
            onChange={e => update({transcriptionModel: e.target.value})}/></label>
          <label className="wide check-option"><input type="checkbox" checked={reuse}
            onChange={e => update({reuseTextServiceForASR: e.target.checked})}/>复用文字模型的服务地址与密钥</label>
        </>}
        {online && <>
          {reuse ? <p className="wide muted small">当前地址 {speech.baseUrl || '尚未填写'}</p> : <>
            {(custom || service === 'dashscope') && <label className="wide">语音服务地址
              <input value={draft.transcriptionBaseUrl || ''} placeholder="填写服务的基础地址" spellCheck={false}
                onChange={e => update({transcriptionBaseUrl: e.target.value, transcriptionApiKey: ''})}/>
            </label>}
            <label className="wide">语音识别密钥<input type="password" autoComplete="off" value={draft.transcriptionApiKey || ''}
              placeholder={preset ? '填写 ' + preset.name + ' 的 API Key' : '填写服务商的 API Key'}
              onChange={e => update({transcriptionApiKey: e.target.value.trim()})}/></label>
          </>}
          <p className="wide speech-hint">音频会发送到所选服务。{preset?.hint}</p>
          <div className="wide speech-test">
            <button className="secondary" disabled={working} onClick={() => void test()}>测试连接</button>
            {feedback ? <span className={'connection-feedback ' + feedback.type} role={feedback.type === 'error' ? 'alert' : 'status'}>
              {working && <Loader2 size={14} className="spin"/>}{feedback.type === 'success' && <Check size={15}/>}{feedback.message}
            </span> : <small>仅发送约 2.5 秒的内置测试音频。</small>}
          </div>
          <label className="wide check-option"><input type="checkbox" checked={!!draft.fallbackToLocalASR}
            onChange={e => setDraft({...draft, fallbackToLocalASR: e.target.checked})}/>在线识别失败时自动回退到本机识别</label>
        </>}
        {(!online || draft.fallbackToLocalASR) && <div className="wide local-model">
          <label>本地模型<input spellCheck={false} value={draft.whisperModel} placeholder="tiny.en" list="whisper-models"
            onChange={e => setDraft({...draft, whisperModel: e.target.value})}/></label>
          <datalist id="whisper-models"><option value="tiny.en">内置 · 英语</option><option value="tiny">内置 · 多语种</option></datalist>
          <p className="speech-hint">{localHint(draft)}</p>
        </div>}
      </div>
      <div className="dialog-actions">
        <small>返回设置页后，点「保存设置」生效。</small>
        <button className="secondary push-right" onClick={onClose}>取消</button>
        <button className="primary" disabled={working} onClick={apply}>完成</button>
      </div>
    </div>
  </Dialog>;
}
