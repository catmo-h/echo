import { useCallback, useEffect, useRef, useState } from 'react';
import type { MediaUpdateAction, MediaUpdateStatus } from '../shared/types';

type Action = Exclude<MediaUpdateAction, 'status'>;

export function updateMessage(status: MediaUpdateStatus) {
  if (status.message) return status.message;
  switch (status.state) {
    case 'current': return status.updated ? '视频获取组件已更新至 ' + status.currentVersion : '视频获取组件已是最新版本 ' + status.currentVersion;
    case 'available': return '视频获取组件有新版本 ' + status.latestVersion;
    case 'recovered': return '已回退到可用版本 ' + status.currentVersion;
    case 'custom': return '正在使用自定义视频获取程序，请自行更新。';
    default: return '组件更新未完成，请稍后重试。';
  }
}

/** One request at a time across navigation. Discard responses for a previously saved path. */
export function useMediaUpdate(savedPath: string | undefined) {
  const [status, setStatus] = useState<MediaUpdateStatus>();
  const [pending, setPending] = useState<Action>();
  const [lastAction, setLastAction] = useState<Action>();
  const active = useRef<Action | undefined>(undefined);
  const epoch = useRef(0);
  const enabled = savedPath !== undefined && !savedPath && typeof window.tingju?.mediaUpdate === 'function';
  const run = useCallback(async (action: Action) => {
    if (!enabled || active.current) return;
    const request = epoch.current;
    active.current = action;
    setPending(action);
    let result: MediaUpdateStatus;
    try {
      result = await window.tingju.mediaUpdate(action);
    } catch {
      result = {state: 'failed', currentVersion: '', message: action === 'install'
        ? '更新失败，请稍后重试。' : '无法检查组件更新，请稍后重试。'};
    }
    if (request !== epoch.current) return;
    active.current = undefined;
    setPending(undefined);
    setLastAction(action);
    setStatus(result);
    return result;
  }, [enabled]);

  useEffect(() => {
    setStatus(undefined);
    setPending(undefined);
    setLastAction(undefined);
    if (enabled) void run('auto');
    return () => { epoch.current++; active.current = undefined; };
  }, [enabled, run]);

  const available = enabled && status?.state === 'available';
  const installFailed = enabled && lastAction === 'install' && (status?.state === 'failed' || status?.state === 'recovered');
  return { enabled: enabled && status?.state !== 'custom', run, pending,
    status: enabled ? status : undefined, lastAction, available, installFailed };
}
