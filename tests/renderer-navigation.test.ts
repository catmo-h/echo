import test from 'node:test';
import assert from 'node:assert/strict';
import { platformFromURL, searchDestination } from '../src/renderer/navigation';

test('plain search uses selected platform and safely encodes punctuation',()=>{
  assert.equal(searchDestination(' English & 中文? ', 'bilibili'),'https://search.bilibili.com/all?keyword=English+%26+%E4%B8%AD%E6%96%87%3F');
  assert.equal(searchDestination('spoken English', 'youtube'),'https://www.youtube.com/results?search_query=spoken+English');
});

test('explicit video links retain their platform and Bilibili page',()=>{
  assert.equal(searchDestination('https://www.bilibili.com/video/BV1xx411c7mD/?p=2','youtube'),'https://www.bilibili.com/video/BV1xx411c7mD/?p=2');
  assert.equal(searchDestination('youtu.be/abcdefghijk','bilibili'),'https://youtu.be/abcdefghijk');
  assert.equal(searchDestination('BV1xx411c7mD','youtube'),'https://www.bilibili.com/video/BV1xx411c7mD/?p=1');
  assert.equal(searchDestination('https://untrusted.example/','bilibili'),'https://untrusted.example/','explicit URLs are handed unchanged to native validation');
});

test('platform indicator recognizes only exact platform domains and subdomains',()=>{
  assert.equal(platformFromURL('https://search.bilibili.com/all?keyword=test'),'bilibili');
  assert.equal(platformFromURL('https://www.youtube.com/watch?v=abcdefghijk'),'youtube');
  assert.equal(platformFromURL('https://notbilibili.com/'),null);
  assert.equal(platformFromURL('https://bilibili.com.evil.example/'),null);
  assert.equal(platformFromURL(''),null);
});

test('Tencent links, searches and platform indicators preserve the requested video',()=>{
 assert.equal(searchDestination('v.qq.com/x/page/x1234567890.html','youtube'),'https://v.qq.com/x/page/x1234567890.html');
 assert.equal(searchDestination('日语 & 原声','tencent'),'https://v.qq.com/x/search/?q=%E6%97%A5%E8%AF%AD+%26+%E5%8E%9F%E5%A3%B0');
 assert.equal(platformFromURL('https://v.qq.com/x/page/x1234567890.html'),'tencent');
 assert.equal(platformFromURL('https://v.qq.com.evil.example/'),null);
});
