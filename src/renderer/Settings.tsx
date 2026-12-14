import { useCallback, useEffect, useRef, useState } from 'react';
import { AudioLines, Check, CircleAlert, Cpu, Loader2, Save, Settings as Gear, Settings2 } from 'lucide-react';
import type { AppSettings, Dependencies } from '../shared/types';
import { applyTextSettings } from '../shared/model-settings';
import { ChromeSessions } from './ChromeSessions';
import { SettingsCard } from './SettingsCard';
import { SpeechSettings, speechSummary } from './SpeechSettings';
import { updateMessage } from './useMediaUpdate';
import type { Studio } from './useStudio';

interface SettingsProps {
  studio: Studio;
  chromeOpen: boolean;
  setChromeOpen(value: boolean): void;
}

export default function Settings(props: SettingsProps) {
  const saved = props.studio.snapshot?.settings;
  if (!saved) return <div className="empty-state"><Settings2/><h2>正在读取设置</h2></div>;
  return <SettingsForm {...props} saved={saved}/>;
}

function SettingsForm({studio, saved, chromeOpen, setChromeOpen}: SettingsProps & {saved: AppSettings}) {
  const [form, setForm] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [speechOpen, setSpeechOpen] = useState(false);
  const [tools, setTools] = useState<Dependencies | null>(null);
  const [checking, setChecking] = useState(false);
  const generation = useRef(0);
  const closeSpeech = useCallback(() => setSpeechOpen(false), []);
  const check = useCallback(async () => {
    const id = ++generation.current;
    setChecking(true);
    try {
      const result = await window.tingju.dependencies();
      if (generation.current === id) setTools(result);
    } catch (error) {
      if (generation.current !== id) return;
      setTools(null);
      throw error;
    } finally {
      if (generation.current === id) setChecking(false);
    }
  }, []);
  useEffect(() => {
    studio.execute(check);
    return () => { generation.current++; };
  }, [check, studio.execute]);

  const openPanel = async () => {
    if (!window.tingju.openModelSettings) throw new Error('请在 Echo 桌面应用中打开模型设置。');
    const {apiBaseUrl, apiKey, chatModel, modelPanel} = form;
    setSaving(true);
    try {
      const patch = await window.tingju.openModelSettings({apiBaseUrl, apiKey, chatModel, ...(modelPanel ? {modelPanel} : {})});
      if (!patch) return;
      // The native sheet only commits text models. Keep pending speech and path edits local.
      const next = applyTextSettings(saved, form.activeModelProfile, patch);
      if (!next) throw new Error('模型设置已变更，请重新打开设置页。');
      setForm(current => ({...current, ...patch}));
      await studio.saveSettings(next);
    } finally { setSaving(false); }
  };
  const save = async () => {
    setSaving(true);
    try { await studio.saveSettings(form); await check(); }
    finally { setSaving(false); }
  };
  const {media} = studio;
  const {status, pending} = media;
  const pathChanged = form.ytDlpPath.trim() !== saved.ytDlpPath.trim();
  const install = media.available || media.installFailed;
  const checkTools = async () => {
    if (pathChanged || !media.enabled) return check();
    const result = await media.run(install ? 'install' : 'check');
    if (result?.state === 'current') studio.setNotice(updateMessage(result));
    await check();
  };
  const version = status?.currentVersion;
  const componentLabel = pending === 'install' ? '正在更新视频获取组件…'
    : pending === 'check' ? '正在检查组件版本…'
    : media.available ? '视频获取组件 ' + (version ? version + ' → ' : '') + (status?.latestVersion || '有更新')
    : status?.state === 'recovered' ? '视频获取组件已回退至 ' + version
    : media.installFailed ? '视频获取组件更新失败'
    : status?.state === 'failed' && media.lastAction === 'check' ? '无法检查组件更新'
    : '';
  const toolHint = [
    pathChanged ? '请先保存自定义路径' : saved.ytDlpPath ? '自定义视频获取程序需自行更新' : version ? '视频获取组件 ' + version : '',
    status?.state === 'recovered' || status?.state === 'failed' ? status.message : '',
    ...(tools?.details || []),
  ].filter(Boolean).join('\n');
  const model = form.apiBaseUrl && form.chatModel ? '默认模型 · ' + form.chatModel : '选择服务商和默认模型';
  const panel = form.modelPanel;
  const overrides = panel?.questions || panel?.subtitles
    ? '问答和导读 · ' + (panel.questions?.model || '跟随默认模型') + '\n字幕翻译 · ' + (panel.subtitles?.model || '跟随默认模型')
    : undefined;

  return <div className="settings-page page-scroll">
    <div className="page-title">
      <div><h1>设置</h1><p>连接语言服务，选择字幕生成方式。学习记录保存在这台电脑。</p></div>
      <button className="primary" disabled={saving || pending === 'install'} onClick={() => studio.execute(save)}>
        {saving ? <Loader2 className="spin" size={16}/> : <Save size={16}/>}保存设置
      </button>
    </div>
    <div className="settings-list">
      <SettingsCard icon={Cpu} title="模型设置" action="管理模型" hint={overrides} dialog
        disabled={saving} onClick={() => studio.execute(openPanel)}>{model}</SettingsCard>
      <SettingsCard icon={AudioLines} title="语音识别" action="设置语音识别" dialog
        disabled={saving} onClick={() => setSpeechOpen(true)}>{speechSummary(form)}</SettingsCard>
      <ChromeSessions studio={studio} open={chromeOpen} setOpen={setChromeOpen}/>
      <SettingsCard icon={Gear} title="本机工具状态" pending={checking || !!pending} disabled={saving || pathChanged}
        action={pending === 'install' ? '更新中' : pathChanged ? '请先保存' : media.available ? '立即更新' : media.installFailed ? '重试更新' : '重新检测'}
        hint={toolHint || undefined} onClick={() => studio.execute(checkTools)}>
        <span className="dependency-items" role="status">
          {checking ? '正在检测…' : !tools ? '未获取到工具状态，请重新检测' :
            ([['视频音频获取', tools.ytDlp], ['音频转换', tools.ffmpeg], ['本地识别', tools.whisper]] as const)
              .map(([name, ready], index) => index === 0 && !pathChanged && componentLabel
                ? <span key={name} className="unavailable"><CircleAlert size={14}/>{componentLabel}</span>
                : <span key={name} className={ready ? 'available' : 'unavailable'}>
                    {ready ? <Check size={15} strokeWidth={2.25}/> : <CircleAlert size={14}/>}{name}{ready ? '可用' : '未就绪'}
                    {index === 0 && saved.ytDlpPath ? '（自定义）' : ''}
                  </span>)}
        </span>
      </SettingsCard>
    </div>
    <details className="advanced-settings">
      <summary><strong>高级设置</strong><span>网络代理、自定义工具路径</span></summary>
      <div className="form-grid">
        {([
          ['proxyUrl', '网络代理', '例如 http://127.0.0.1:7890'],
          ['ytDlpPath', '视频获取程序路径'],
          ['ffmpegPath', '音频转换程序路径'],
          ['whisperPath', '本地识别程序路径'],
        ] as const).map(([field, label, hint]) => <label key={field}>{label}
          <input value={form[field]} spellCheck={false} placeholder={hint || '留空使用内置工具'}
            onChange={event => setForm({...form, [field]: event.target.value})}/>
        </label>)}
      </div>
      {!!toolHint && <p className="dependency-details">{toolHint}</p>}
    </details>
    {speechOpen && <SpeechSettings form={form} onClose={closeSpeech} onApply={value => { setForm(value); closeSpeech(); }}/>}
  </div>;
}
