import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, createLucideIcon, Link2, Loader2, RefreshCw } from 'lucide-react';
import type { ChromeLoginResult, ChromeProfile, VideoProvider } from '../shared/types';
import { Dialog } from './Dialogs';
import { platformHome, platformLabels } from './navigation';
import { SettingsCard } from './SettingsCard';
import type { Studio } from './useStudio';

const BrowserKey = createLucideIcon('BrowserKey', [
  ['path', {d: 'M2 13V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-7M2 8h20', key: 'window'}],
  ['path', {d: 'M8.9 18.6A3.5 3.5 0 1 1 6.4 16L12 10.5h2.5V13H13v2h-2z', key: 'key'}],
  ['path', {d: 'M5.4 19.2h.01', key: 'hole'}],
]);
const platforms = ['youtube', 'bilibili', 'tencent'] as const;

export function ChromeSessions({studio, open, setOpen}: {studio: Studio; open: boolean; setOpen(value: boolean): void}) {
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [profile, setProfile] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<VideoProvider | null>(null);
  const [error, setError] = useState('');
  const [results, setResults] = useState<Partial<Record<VideoProvider, ChromeLoginResult>>>({});
  const mounted = useRef(true);
  const operation = useRef<'profiles' | VideoProvider | null>(null);
  const close = useCallback(() => setOpen(false), [setOpen]);
  const readProfiles = useCallback(async () => {
    if (operation.current) return;
    operation.current = 'profiles';
    setLoading(true);
    setError('');
    try {
      const available = await window.tingju.listChromeProfiles();
      if (!mounted.current) return;
      setProfiles(available);
      setResults({});
      setProfile(current => available.some(item => item.id === current) ? current :
        (available.find(item => item.isDefault) || available[0])?.id || '');
    } catch (cause) {
      if (!mounted.current) return;
      setProfiles([]);
      setProfile('');
      setResults({});
      setError(cause instanceof Error ? cause.message : '无法读取 Chrome 配置，请重试。');
    } finally { operation.current = null; if (mounted.current) setLoading(false); }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void readProfiles();
    return () => { mounted.current = false; };
  }, [readProfiles]);

  const importSession = async (provider: VideoProvider) => {
    if (!profile || operation.current) return;
    operation.current = provider;
    setBusy(provider);
    setError('');
    setResults(current => ({...current, [provider]: undefined}));
    try {
      const result = await window.tingju.importChromeLogin({provider, profileId: profile});
      if (mounted.current) setResults(current => ({...current, [provider]: result}));
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : '会话导入未完成，请重试。');
    } finally { operation.current = null; if (mounted.current) setBusy(null); }
  };
  const openPlatform = async (provider: VideoProvider) => {
    close();
    studio.changePage('browse');
    await window.tingju.navigate(platformHome(provider), provider);
  };
  const selected = profiles.find(item => item.id === profile);
  const imported = Object.values(results).some(result => result && result.imported > 0);
  const summary = loading ? '正在读取 Chrome 配置…' : selected ?
    (imported ? '已连接' : '已选择') + ' Chrome 配置：' + selected.name :
    error ? '无法读取 Chrome 配置' : '未找到 Chrome 配置';

  return <>
    <SettingsCard icon={BrowserKey} title="沿用 Chrome 登录" action="管理平台登录" dialog onClick={() => setOpen(true)}>
      {summary + ' · 支持 ' + platforms.map(id => platformLabels[id]).join('、')}
    </SettingsCard>
    {open && <Dialog title="管理平台登录" onClose={close} wide closeDisabled={!!busy}>
      <div className="session-profile">
        <label>Chrome 配置
          <select aria-label="Chrome 配置" value={profile} disabled={loading || !!busy || !profiles.length}
            onChange={event => { setProfile(event.target.value); setResults({}); setError(''); }}>
            {profiles.length ? profiles.map(item => <option key={item.id} value={item.id}>
              {item.name}{item.isDefault ? ' · 默认' : ''}
            </option>) : <option value="">{loading ? '正在读取…' : '未找到可用配置'}</option>}
          </select>
        </label>
        <button className="text-button" disabled={loading || !!busy} onClick={() => void readProfiles()}>
          <RefreshCw className={loading ? 'spin' : ''} size={14}/>刷新配置
        </button>
      </div>
      {error && <p className="session-error" role="alert">{error}</p>}
      {!loading && !profiles.length && !error && <p className="session-note">请先在 Chrome 中登录相应平台，再刷新配置。</p>}
      <div className="session-platform-list">{platforms.map(provider => <div className="session-platform" key={provider}>
        <div className="session-row">
          <strong><span className={'source-dot ' + provider}/>{platformLabels[provider]}</strong>
          <button className="secondary small" aria-label={'导入 ' + platformLabels[provider] + ' 会话'}
            disabled={!profile || loading || !!busy} onClick={() => void importSession(provider)}>
            {busy === provider ? <Loader2 className="spin" size={14}/> : <Link2 size={14}/>}导入会话
          </button>
          <button className="text-button" aria-label={'打开 ' + platformLabels[provider] + ' 查看'} disabled={!!busy}
            onClick={() => studio.execute(() => openPlatform(provider))}>打开平台查看<ArrowUpRight size={13}/></button>
        </div>
        {busy === provider && <p className="session-note" role="status">正在导入 {platformLabels[provider]} 会话…如出现钥匙串提示，请在系统窗口确认。</p>}
        {results[provider] && <div className="session-result" role="status">
          <p>{results[provider].status}</p>
          <p>导入 {results[provider].imported} 条会话记录，跳过 {results[provider].skipped} 条。请打开平台确认登录是否生效。</p>
        </div>}
      </div>)}</div>
      <div className="dialog-actions">
        <small>只导入所选平台的会话，不修改 Chrome。</small>
        <button className="primary push-right" disabled={!!busy} onClick={close}>完成</button>
      </div>
    </Dialog>}
  </>;
}
