import test from 'node:test';
import assert from 'node:assert/strict';
import {isVideoId,parseVideoKey,videoURL,videoIdFromURL} from '../src/shared/video';

test('video identity preserves YouTube keys and isolates Bilibili parts',()=>{
 assert.equal(videoURL('fixture6745'),'https://www.youtube.com/watch?v=fixture6745');
 assert.equal(parseVideoKey('bilibili:BV1xx411c7mD:p2')?.page,2);
 assert.equal(videoIdFromURL('https://www.bilibili.com/video/BV1xx411c7mD/?p=2'),'bilibili:BV1xx411c7mD:p2');
 assert.equal(videoIdFromURL('https://www.bilibili.com/video/BV1xx411c7mD/'),'bilibili:BV1xx411c7mD:p1');
 assert.notEqual(videoURL('bilibili:BV1xx411c7mD:p1'),videoURL('bilibili:BV1xx411c7mD:p2'));
});
test('video identity rejects malformed ids and untrusted URLs',()=>{
 for(const id of ['bilibili:BV1xx411c7mD:p0','bilibili:BV1xx411c7mD:p01','bilibili:BV1xx411c7mD:p100000','../../state.json',null])assert.equal(isVideoId(id),false);
 for(const url of ['http://www.bilibili.com/video/BV1xx411c7mD/','https://www.bilibili.com.evil.test/video/BV1xx411c7mD/','https://a:b@www.bilibili.com/video/BV1xx411c7mD/','https://www.bilibili.com:123/video/BV1xx411c7mD/','https://www.bilibili.com/video/BV1xx411c7mD/?p=-1'])assert.equal(videoIdFromURL(url),null);
});
test('accepted source URLs roundtrip the same identity and reject ambiguous parameters',()=>{
 for(const key of ['fixture6745','bilibili:BV59cc94a53c:p1','bilibili:BV59cc94a53c:p2'])assert.equal(videoIdFromURL(videoURL(key)),key);
 for(const url of ['https://www.bilibili.com/video/BV59cc94a53c/?p=1&p=2','https://www.bilibili.com/video/BV59cc94a53c/?p=','https://www.youtube.com/watch?v=fixture6745&v=fixturefe9f','https://www.youtube.com/anything/fixture6745','https://youtu.be/fixture6745/evil','https://evil.youtube.com/watch?v=fixture6745'])assert.equal(videoIdFromURL(url),null);
});

test('Tencent links preserve VID through desktop cover, mobile and player variants',()=>{
 const key='tencent:abc123def45';
 for(const value of [
  'https://v.qq.com/x/page/abc123def45.html',
  'https://v.qq.com/x/cover/abcdefghijklmno/abc123def45.html',
  'https://v.qq.com/x/cover/abcdefghijklmno.html?vid=abc123def45',
  'https://m.v.qq.com/x/m/play?vid=abc123def45&cid=abcdefghijklmno',
  'https://v.qq.com/txp/iframe/player.html?vid=abc123def45'
 ])assert.equal(videoIdFromURL(value),key);
 for(const value of [
  'https://v.qq.com.attacker.test/x/page/abc123def45.html',
  'https://v.qq.com/x/page/abc123def45.html?vid=other123456',
  'https://v.qq.com/x/cover/abcdefghijklmno.html?vid=abc123def45&vid=other123456',
  'https://mail.qq.com/x/page/abc123def45.html'
 ])assert.equal(videoIdFromURL(value),null);
 assert.equal(videoURL(key),'https://v.qq.com/x/page/abc123def45.html');
});
