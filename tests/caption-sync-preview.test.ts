import test from 'node:test';
import assert from 'node:assert/strict';
import { captionTimingHint, preciseCaptionTime, previewCaptionSync } from '../src/core/captionSyncPreview';
import type { Caption } from '../src/shared/types';

// Controlled captions: these test range behavior, not speech alignment accuracy.
const captions: Caption[] = [
  { id: 'a', start: 1, end: 2, text: 'First.', translation: '第一句', source: 'youtube' },
  { id: 'b', start: 5, end: 7, text: 'Second.', translation: '第二句', source: 'manual', words: [{ text: 'Second.', start: 5, end: 7, endEstimated: true }] },
  { id: 'c', start: 10, end: 11, text: 'Third.', translation: '第三句', source: 'youtube' },
  { id: 'd', start: 16, end: 18, text: 'Last.', translation: '末句', source: 'youtube' },
];
test('single sentence is the explicit default range, with a cloned complete CAS snapshot', () => {
  const before = structuredClone(captions);
  const preview = previewCaptionSync(captions, 'b', 'b', 6, 30);
  assert.deepEqual(preview.request.captionIds, ['b']);
  assert.equal(preview.request.anchorCaptionId, 'b'); assert.equal(preview.delta, 1);
  assert.equal(preview.after[0].start, 6); assert.equal(preview.after[0].end, 8);
  assert.deepEqual(preview.request.expected, [captions[1]]); assert.notEqual(preview.request.expected[0], captions[1]);
  preview.request.expected[0].words![0].start = 99;
  assert.deepEqual(captions, before, 'preview cannot mutate original captions or nested words');
});
test('first and last include every sentence between them and preserve relative timing', () => {
  const preview = previewCaptionSync(captions, 'b', 'c', 7.25, 30);
  assert.deepEqual(preview.request.captionIds, ['b', 'c']);
  assert.deepEqual(preview.after.map(item => [item.start, item.end]), [[7.25, 9.25], [12.25, 13.25]]);
});
test('invalid, reversed and crossing ranges are blocked rather than moving unselected captions', () => {
  assert.throws(() => previewCaptionSync(captions, 'c', 'b', 8), /顺序/);
  assert.throws(() => previewCaptionSync(captions, 'missing', 'b', 8), /顺序/);
  assert.throws(() => previewCaptionSync(captions, 'b', 'b', 1.5), /重叠/);
  assert.throws(() => previewCaptionSync(captions, 'b', 'b', 12), /越过/);
  assert.throws(() => previewCaptionSync(captions, 'b', 'b', 9), /重叠/);
});
test('preview rejects invalid video limits and accepts exact touching boundaries', () => {
  assert.throws(() => previewCaptionSync(captions, 'a', 'a', -1), /无效/);
  assert.throws(() => previewCaptionSync(captions, 'd', 'd', 29, 30), /结尾/);
  assert.throws(() => previewCaptionSync(captions, 'a', 'a', NaN), /无效/);
  assert.equal(previewCaptionSync(captions, 'b', 'b', 8, 30).after[0].end, 10);
  assert.equal(previewCaptionSync(captions, 'b', 'b', 2, 30).after[0].start, 2);
});
test('timing hints distinguish estimated starts, estimated ends and user alignment', () => {
  assert.equal(captionTimingHint(captions[0]), null);
  assert.equal(captionTimingHint(captions[1])?.label, '词尾估算');
  assert.equal(captionTimingHint(captions[1], { includeEstimatedEnd: false }), null, 'Transcript list suppresses ubiquitous endEstimated noise');
  assert.equal(captionTimingHint({ ...captions[1], words: [{ ...captions[1].words![0], estimated: true }] }, { includeEstimatedEnd: false })?.label, '时间估算');
  assert.equal(captionTimingHint({ ...captions[1], timingAdjusted: true }, { includeEstimatedEnd: false })?.label, '已同步');
  assert.equal(preciseCaptionTime(464.9996), '7:45.000');
});

test('preview supports anchoring on a middle or final sentence inside the selected range', () => {
  const preview = previewCaptionSync(captions, 'a', 'c', 6, 30, 'b');
  assert.equal(preview.anchorId, 'b');
  assert.equal(preview.request.anchorCaptionId, 'b');
  assert.equal(preview.delta, 1);
  assert.deepEqual(preview.after.map(item => [item.id, item.start, item.end]), [['a', 2, 3], ['b', 6, 8], ['c', 11, 12]]);
  assert.throws(() => previewCaptionSync(captions, 'b', 'c', 6, 30, 'a'), /锚点/);
});
