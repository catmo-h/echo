"""Synthetic recognition responses exercise the actual proofreader without downloads."""
import runpy
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

lib = runpy.run_path(str(Path(__file__).resolve().parents[1]/'scripts/proofread.py'))
rate = lib['RATE']


def span(text, a, b):
    return dict(text=text, start=a, end=b, endEstimated=True)


class Stub:
    def __init__(self, *passes):
        self.passes = iter(passes)
        self.calls = []

    def transcribe(self, audio, **opts):
        self.calls.append(len(audio)/rate)
        words = [SimpleNamespace(word=t, start=a, end=b, probability=p)
                 for t,a,b,p in next(self.passes)]
        return [SimpleNamespace(words=words,no_speech_prob=.02,avg_logprob=-.2)], None


def run(model, words, duration=10, manual=False, speech=None):
    speech = [(0, duration)] if speech is None else speech
    vad = SimpleNamespace(get_speech_timestamps=lambda *a,**kw:
                          [dict(start=round(lo*rate),end=round(hi*rate)) for lo,hi in speech])
    with patch.dict(sys.modules, {'faster_whisper.vad':vad}):
        return lib['verify'](model,bytes(duration*rate),words,0,'en',manual)


class ProofreadTest(unittest.TestCase):
    def test_manual_reads_only_missing_voiced_span(self):
        source = [span('Hello!',0,1),span('Bye!',5,6)]
        model = Stub([('Yes!',.17,.90,.94)])
        result = run(model,source,manual=True,speech=[(0,1),(2,3),(5,6)])
        self.assertEqual(result['retries'],[[2,3]])
        self.assertEqual(result['words'][::2],source)
        self.assertEqual(result['words'][1]['text'],'Yes')
        self.assertTrue(result['words'][1]['needsReview'])
        self.assertAlmostEqual(model.calls[0],1.32)
        result = run(Stub([]),source,manual=True,speech=[(2,3)])
        self.assertEqual(result['words'][1]['text'],'[听不清]')

    def test_manual_speech_gaps_bound_insertions_and_skip_laughter(self):
        source = [span('Ready?',0,1),span('Ready!',1.8,2.7),span('Next.',5,6)]
        model = Stub([('Hehehe',.1,.7,.49)], [('Yes!',.08,1.05,.95)])
        result = run(model,source,manual=True,speech=[(0,2.7),(2.7,4),(5,6)])
        self.assertEqual([w['text'] for w in result['words']], ['Ready?','Ready!','Yes','Next.'])
        self.assertGreaterEqual(result['words'][2]['start'],2.7)
        self.assertEqual(result['words'][2]['end'],4)
        self.assertEqual([w for w in result['words'] if 'cueId' not in w], source)

    def test_auto_matches_different_tokenization_and_keeps_compound_tail(self):
        source = [span('changing/evolving.',0,1.6),span('Does',1.6,1.9)]
        heard = [('changing',.1,.5,.99),('slash',.5,.82,.25),('evolving.',.82,1.35,.96),('Does',1.35,1.82,.9)]
        result = run(Stub(heard,heard),source)
        self.assertEqual([w['text'] for w in result['words']],['changing/evolving.','Does'])
        self.assertGreaterEqual(result['words'][0]['end'],1.5)
        self.assertLessEqual(result['words'][0]['end'],result['words'][1]['start'])
        self.assertLessEqual(max(b-a for a,b in result['retries']),7)

    def test_auto_only_corrects_confirmed_words_and_keeps_repeat(self):
        heard=[('Great',0,.35,.93),('great',.36,.79,.98),('news!',.9,1.4,.94)]
        source=[span('Great',0,.38),span('great',.38,.8),span('new',.8,1.4)]
        result=run(Stub(heard,heard),source)
        self.assertEqual([w['text'] for w in result['words']],['Great','great','news'])
        result=run(Stub(heard,[('next',.9,1.4,.9)]),source)
        self.assertTrue(result['words'][-1]['needsReview'])
        self.assertEqual(result['words'][-1]['text'],'new')

    def test_auto_recovers_an_omitted_answer_between_anchors(self):
        heard=[('Ready?',0,.35,.89),('Yes!',.9,1.28,.95),('Next.',1.8,2.2,.99)]
        output=run(Stub(heard,heard),[span('Ready?',0,.35),span('Next.',1.8,2.2)])
        self.assertEqual([w['text'] for w in output['words']],['Ready?','Yes','Next.'])
        self.assertEqual(output['words'][1]['heardMark'],'!')

    def test_dense_neighbouring_disputes_share_a_bounded_retry(self):
        words = [span('name',i*.3,i*.3+.23) for i in range(50)]
        heard = words.copy()
        anchors = [(i,i) for i in range(50) if i not in (5,8,11,32)]+[(50,50)]
        ranges=lib['retry_ranges'](words,heard,anchors,0,15)
        self.assertEqual(len(ranges),2)
        self.assertTrue(all(0<b-a<=7 for a,b,_ in ranges))
        self.assertEqual(sum(len(keys) for _,_,keys in ranges),4)


if __name__=='__main__':
    unittest.main()
