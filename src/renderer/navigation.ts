import type { VideoProvider } from '../shared/types';

export const platformLabels: Record<VideoProvider, string> = { youtube: 'YouTube', bilibili: 'Bilibili', tencent: '腾讯视频' };
export const platformHome = (platform: VideoProvider) => platform === 'tencent' ? 'https://v.qq.com/' : platform === 'bilibili' ? 'https://www.bilibili.com/' : 'https://www.youtube.com/';

export function platformFromURL(value: string): VideoProvider | null {
  try {
    const host = new URL(value).hostname.toLowerCase();
    if (host === 'v.qq.com' || host.endsWith('.v.qq.com')) return 'tencent';
    if (host === 'bilibili.com' || host.endsWith('.bilibili.com') || host === 'b23.tv') return 'bilibili';
    if (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtu.be') return 'youtube';
  } catch { /* The native host validates all navigation requests. */ }
  return null;
}

// Explicit links keep their destination; only plain search terms use the selected platform.
export function searchDestination(input: string, platform: VideoProvider): string {
  const query = input.trim();
  if (!query) return platformHome(platform);
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(query)) return query;
  if (/^(?:(?:www|m|music|search)\.)?(?:youtube\.com|bilibili\.com|youtu\.be|b23\.tv|v\.qq\.com)(?:\/|$)/i.test(query)) return `https://${query}`;
  if (/^BV[A-Za-z\d]{10}$/.test(query)) return `https://www.bilibili.com/video/${query}/?p=1`;
  if (platform === 'youtube' && /^[A-Za-z\d_-]{11}$/.test(query)) return `https://www.youtube.com/watch?v=${query}`;
  const url = new URL(platform === 'tencent' ? 'https://v.qq.com/x/search/' : platform === 'bilibili' ? 'https://search.bilibili.com/all' : 'https://www.youtube.com/results');
  url.searchParams.set(platform === 'tencent' ? 'q' : platform === 'bilibili' ? 'keyword' : 'search_query', query);
  return url.href;
}
