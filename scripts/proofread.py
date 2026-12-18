"""Acoustic verification of one bounded, absolute-time slice of platform words."""
import math
import re
from collections import Counter

RATE = 16000


def core(text):
    return ''.join(c for c in text.casefold() if c.isalnum())


def match_words(source, heard):
    """Order-preserving, time-weighted common subsequence. Occurrences matter."""
    # Keep only temporally plausible pairs. A Fenwick tree stores the best
    # chain ending before each heard occurrence, even for a fast speaker.
    tree = [(0, None)] * (len(heard) + 1)

    def best(prefix):
        result = (0, None)
        while prefix:
            if tree[prefix][0] > result[0]:
                result = tree[prefix]
            prefix -= prefix & -prefix
        return result

    occurrences = {}
    for j, word in enumerate(heard):
        occurrences.setdefault(core(word['text']), []).append(j)
    for i, word in enumerate(source):
        key = core(word['text'])
        if not key:
            continue
        for j in reversed(occurrences.get(key, [])):
            distance = abs(heard[j]['start'] - word['start'])
            if distance > (7 if word.get('endEstimated') else 3.2):
                continue
            score, prior = best(j)
            score += 1 / (1 + distance * .55)
            node = (i, j, prior)
            pos = j + 1
            while pos < len(tree):
                if score > tree[pos][0]:
                    tree[pos] = (score, node)
                pos += pos & -pos
    node = best(len(heard))[1]
    result = []
    while node:
        i, j, node = node
        result.append((i, j))
    return result[::-1]


def gaps(speech, covered):
    """Only voiced intervals outside real cue coverage warrant insertion."""
    for lo, hi in speech:
        cursor = lo
        for word in covered:
            if word['end'] <= cursor:
                continue
            if word['start'] >= hi:
                break
            if word['start'] - cursor > .48:
                yield cursor, word['start']
            cursor = max(cursor, word['end'])
        if hi - cursor > .48:
            yield cursor, hi


def equivalent_span(original, heard):
    """One written occurrence can cover several recognized words.
    Preserve punctuation and spelling, with the *whole* acoustic interval.
    """
    if len(original) != 1 or len(heard) < 2:
        return None
    word = original[0]
    spoken = ''.join(core(w['text']) for w in heard)
    if not spoken or spoken not in {core(word['text']), core(word['text'].replace('/', ' slash '))}:
        return None
    return dict(heard[-1], start=heard[0]['start'])


def retry_ranges(source, heard, pairs, start, stop):
    """Plan once to share overlapping context between neighbouring disputes."""
    result = []
    i = j = 0
    for si, hj in pairs:
        original, alternative = source[i:si], heard[j:hj]
        left = heard[j-1]['end'] if j else start
        right = heard[hj]['start'] if hj < len(heard) else stop
        i, j = si+1, hj+1
        disputed = original + alternative
        if not alternative and all(not core(w['text']) for w in original):
            continue
        lo = max(start, max(left, min(w['start'] for w in disputed)) - 1.35)
        hi = min(stop, min(right, max(min(w['start']+.98, w['end']) for w in disputed)) + 1.4)
        if lo >= hi:
            lo, hi = max(start, left-1), min(stop, right+1)
        # Keep each re-listen short. Merge overlapping prompts only for
        # dense speech. In short dialogue the surrounding voice may differ.
        if len(source) > 2*max(1, stop-start) and result:
            prev = result[-1]
            if prev[1] >= lo and hi <= prev[0]+7 and lo >= prev[0]:
                prev[1] = max(hi, prev[1])
                prev[2].append((si,hj))
                continue
        while lo < hi:
            end = min(hi, lo+7)
            result.append([lo, end, [(si,hj)]])
            lo = end
    return result


def verify(model, audio, source, start, language, manual):
    from faster_whisper.vad import get_speech_timestamps
    stop = start + len(audio) / RATE
    speech = [(start + s['start'] / RATE, start + s['end'] / RATE) for s in
              get_speech_timestamps(audio, min_silence_duration_ms=250, speech_pad_ms=60,
                                    min_speech_duration_ms=130, threshold=.40)]
    spans, audit = [], []
    # Preserve named entities in a local hint. Never send raw audio to a text model.
    names = Counter(w['text'].strip(',.?!') for w in source if re.match(r'^[A-Z][a-z]{2}', w['text']))
    phrases = [a['text']+' '+b['text'] for a, b in zip(source, source[1:])
               if a['text'].istitle() and b['text'].istitle()
               and b['start']-a['start'] < 1 and names[b['text']] >= 2]
    hint = ', '.join(dict.fromkeys(phrases + [n for n, count in names.most_common(15) if count >= 2]))[:200]
    vocabulary = Counter(core(w['text']) for w in source)

    def recognize(lo, hi, repeat=False):
        first = max(0, round((lo - start) * RATE))
        last = min(len(audio), round((hi - start) * RATE))
        if last - first < RATE * .15:
            return []
        origin = start + first / RATE
        segments, _ = model.transcribe(audio[first:last], language=None if language == 'auto' else language,
                                       # VAD is only a coverage signal. Cutting the recording at VAD
                                       # edges loses short replies and children's voices over music.
                                       beam_size=2 if repeat else 3, word_timestamps=True, vad_filter=False,
                                       max_new_tokens=max(14, int((hi-lo)*8)) if repeat else None,
                                       condition_on_previous_text=False,
                                       hotwords=hint if repeat and hint and not manual else None,
                                       temperature=0)
        result = []
        for segment in segments:
            if segment.no_speech_prob > .8 and segment.avg_logprob < -1:
                continue
            for w in segment.words or []:
                text = w.word.strip()
                if not core(text) or len(text)>64 or not math.isfinite(w.probability):
                    continue
                a, b = origin + w.start, origin + w.end
                if a >= hi or b < lo:
                    continue
                if b-a <= .02 and w.probability < .5:
                    continue
                # A leading word may absorb seconds of pre-roll in Whisper.
                if b - a > 1.5:
                    if re.search(r'[.?!]$',text) and result and abs(result[-1]['end']-a)<.08:
                        b = a+.74
                    else:
                        a = max(a, b - .8)
                if result and re.match(r'^[,.]\d+$', text) and result[-1]['text'][-1].isdigit():
                    result[-1]['text'] += text
                    result[-1]['end'] = round(max(a+.02, b), 4)
                    continue
                result.append(dict(text=text, start=round(a, 4), end=round(max(a+.02, b), 4),
                                   probability=round(float(w.probability), 3)))
        return result

    def timed(word, acoustic):
        a, b = acoustic['start'], acoustic['end']
        if b - a < .06 and 'start' in word:
            a = max(start, min(a-.12, max(word['start'], a-.48)))
        out = dict(word, start=a, end=b, estimated=False, endEstimated=False)
        if acoustic['text'][-1] in '.?!。？！' and not acoustic['text'].endswith('...'):
            out['heardMark'] = acoustic['text'][-1]
        return out

    def insert(words, uncertain=False):
        output = []
        for w in words:
            text = w['text'].strip('".,?!。！？')
            if not text:
                continue
            word = dict(text=text, cueId='local-'+str(round(w['start']*1000)),
                        needsReview=uncertain or w['probability'] < .55)
            output.append(timed(word, w))
        return output

    if manual:
        result = list(source)
        for lo, hi in gaps(speech, source):
            while lo < hi:
                edge = min(lo + 6, hi)
                heard = recognize(max(start, lo-.16), min(stop, edge+.16))
                heard = [w for w in heard if lo <= (w['start']+w['end'])/2 < edge]
                spans.append([lo, edge])
                # A brief laugh between two subtitles is not a missing answer.
                # Keep the supplied timing intact even if the decoder used pre-roll.
                if heard and all(re.fullmatch(r'(?:ha|he|hi){2,}h?', core(w['text'])) for w in heard):
                    lo = edge
                    continue
                if heard:
                    additions = insert(heard, True)
                    if additions:
                        prev = max((w['end'] for w in source if w['end'] <= lo), default=start)
                        after = min((w['start'] for w in source if w['start'] >= edge), default=stop)
                        additions[0]['start'] = max(prev, additions[0]['start'])
                        additions[-1]['end'] = min(after, max(additions[-1]['end'], edge))
                        result.extend(additions)
                elif edge-lo > .65:
                    result.append(dict(text='[听不清]', start=lo, end=edge, needsReview=True))
                lo = edge
        result.sort(key=lambda w: w['start'])
    else:
        # Non-speech display labels frequently interrupt proper names or noun phrases.
        spoken = [w for w in source if not re.fullmatch(r'\[(music|laughter|applause|cheering)\]', w['text'], re.I)]
        source = spoken or source
        heard = recognize(start, stop)
        pairs = match_words(source, heard) + [(len(source),len(heard))]
        reviews = {}
        for lo, hi, groups in retry_ranges(source, heard, pairs, start, stop):
            spans.append([round(lo, 3), round(hi, 3)])
            candidates = recognize(lo, hi, True)
            for key in groups:
                reviews.setdefault(key, []).extend(candidates)
        result = []
        i = j = 0
        for si, hj in pairs:
            original, alternative = source[i:si], heard[j:hj]
            if original and not alternative and all(not core(w['text']) for w in original):
                result.extend(original)
            elif original or alternative:
                disputed = original + alternative
                left = heard[j-1]['end'] if j else start
                right = heard[hj]['start'] if hj < len(heard) else stop
                check = reviews.get((si,hj), [])
                # Trim context with matched neighbours before relying on the clock.
                def midpoint(w):
                    return (w['start']+w['end'])/2
                low = next((k+1 for k,w in enumerate(check) if j and
                            core(w['text']) == core(heard[j-1]['text']) and abs(w['end']-left) < .36), 0)
                high = next((k for k,w in enumerate(check) if k>=low and hj<len(heard) and
                             core(w['text']) == core(heard[hj]['text']) and abs(w['start']-right) < .36), len(check))
                check = [w for w in check[low:high] if left-.08 <= midpoint(w) < right+.08]
                keys = lambda seq: [core(w['text']) for w in seq]
                clean = [w for w in original if core(w['text'])]
                # A second pass can disambiguate regional spellings using
                # names already printed elsewhere in this same source.
                def consonants(w):
                    return re.sub('[aeiou]+','',core(w['text']))
                if (len(alternative)==len(check)==1 and vocabulary[core(check[0]['text'])]
                        and check[0]['text'].strip(',.?!') in names
                        and len(consonants(check[0])) >= 3 and consonants(check[0])==consonants(alternative[0])):
                    alternative[0] = dict(alternative[0], text=check[0]['text'])
                confirmed = [alternative[k] for k,_ in match_words(alternative, check)]
                # Replacing a token requires two acoustic readings, plus either
                # confidence or independent spelling evidence in this track.
                strong = (alternative and keys(confirmed) == keys(alternative)
                          and all(w['probability'] >= .53 or
                                  (w['probability'] >= .2 and vocabulary[core(w['text'])])
                                  for w in alternative)
                          and all(w['end']-w['start'] >= .035 for w in alternative)
                          and len(alternative) >= len(clean)
                          and len(check) <= len(alternative)+1
                          and all(w['end'] > left-.1 and w['start'] < right+.1 for w in alternative))
                span = equivalent_span(original, alternative)
                if span:
                    replacement = [timed(original[0], span)]
                    # Keep the next cue's onset as an independent bound when
                    # Whisper gives the tail of a compound to that next cue.
                    if (si < len(source) and hj < len(heard) and
                            not source[si].get('estimated') and
                            .12 < source[si]['start'] - right < .85 and
                            heard[hj]['end'] >= source[si]['start']):
                        seam = source[si]['start']-.09
                        replacement[0]['end'] = max(seam, span['end'])
                        heard[hj]['start'] = seam
                elif original and keys(original) == keys(check):
                    replacement = [timed(a, b) for a, b in zip(original, check)]
                elif strong and len(clean) == len(original) and not any(
                        re.search(r'[/&@]|\w-\w',w['text']) for w in original) and (original or
                        (left > start and right < stop and any(a < right and b > left for a,b in speech))):
                    replacement = insert(alternative)
                elif (not alternative and not check and len(original)==1 and i and si<len(source)
                      and any(core(original[0]['text']) == core(w['text']) and
                              abs(original[0]['start']-w['start']) < .4 for w in (source[i-1],source[si]))
                      and right-left < .075):
                    # A doubled automatic token occupies no audio between two
                    # matching anchors. Never collapse a real spoken repetition.
                    replacement = []
                elif not original:
                    # An unconfirmed insertion cannot overwrite silence, a
                    # neighbouring cue or the lookahead of the next window.
                    replacement = []
                    if left>start and right<stop:
                        replacement = insert([w for w in alternative if w['probability'] > .65 and
                                              w['end']-w['start']>.06 and
                                              any(a <= midpoint(w) < b for a, b in gaps(speech, source))], True)
                else:
                    # A burst may contain both a clear correction and a noisy
                    # neighbour. Replace one occurrence only if both readings
                    # independently agree and no other source word claims it.
                    corroborated = dict(match_words(original, check))
                    used = set(corroborated.values())
                    available = [(a, b) for a,b in match_words(alternative, check)
                                 if b not in used and alternative[a]['probability'] >= .48
                                 and alternative[a]['end']-alternative[a]['start']>.05]
                    replacement = []
                    for k,w in enumerate(original):
                        if k in corroborated:
                            replacement.append(timed(w, check[corroborated[k]]))
                            continue
                        candidates = [(a,b) for a,b in available
                                      if abs(w['start']-alternative[a]['start']) < .52
                                      and all((idx<k)==(pos<b) for idx,pos in corroborated.items())
                                      and all(idx==k or idx in corroborated or
                                              abs(v['start']-alternative[a]['start']) >
                                              abs(w['start']-alternative[a]['start'])
                                              for idx,v in enumerate(original))]
                        if (len(candidates)==1 and core(w['text']) and
                                not re.search(r'[/&@]|\w-\w',w['text']) and
                                (len(original)>=len(alternative) or len(core(w['text']))==1)):
                            a,b=candidates[0]
                            replacement.extend(insert([alternative[a]]))
                            available.remove((a,b))
                            corroborated[k]=b
                        else:
                            replacement.append(dict(w, needsReview=True) if core(w['text']) else w)
                audit.append(dict(source=[w['text'] for w in original], local=[w['text'] for w in alternative],
                                  repeat=[w['text'] for w in check], at=round(disputed[0]['start'], 2)))
                result.extend(replacement)
            if si < len(source):
                word, acoustic = source[si], heard[hj]
                aligned = timed(word, acoustic)
                if abs(word['start']-acoustic['start']) > 2 and acoustic['probability'] < .5:
                    aligned['needsReview'] = True
                if (acoustic['probability'] < .18 and .35 < word['start']-acoustic['start'] < .9
                        and result and result[-1].get('heardMark')):
                    # Low-confidence lead-in after a completed utterance.
                    aligned['start'] = min(word['start']-.12, aligned['end']-.04)
                if word['text'].islower() and acoustic['text'][0].isupper() and names.get(acoustic['text'].strip(',.?!')):
                    aligned['text'] = word['text'].capitalize()
                result.append(aligned)
            i, j = si + 1, hj + 1
        # Inferred platform onsets sometimes lag even the next measured word.
        # Interpolate only the inconsistent runs, keeping their lexical order.
        for k in range(len(result)-2, -1, -1):
            word, after = result[k], result[k+1]
            if word['start'] >= after['start']:
                word['start'] = max(start, after['start']-.14)
                word['estimated'] = True
            if word['end'] > after['start']:
                word['end'] = max(word['start']+.001, after['start'])
        for word in result:
            if word.get('endEstimated') and word['end']-word['start'] > 1.6:
                word['end'] = word['start']+1.2
        # Reserve small lead/trail margins *inside* a real gap. They cannot
        # overlap a neighbour or move the published boundary into the next read.
        previous = start
        for k, word in enumerate(result):
            following = result[k+1]['start'] if k+1<len(result) else stop
            a, b = word['start'], word['end']
            if not word.get('estimated'):
                word['start'] = round(max(start, a-min(.16, max(0,a-previous)*.24)), 5)
            if not word.get('endEstimated'):
                room = max(0, following-b)
                trail = min(.36, room*.56)
                if room > .6 and word.get('heardMark'):
                    # A short shouted answer can outlast Whisper's endpoint.
                    voiced_end = next((hi for lo,hi in speech if lo <= b+.06 and b<hi<=b+.75), b)
                    trail = min(room*.75, max(trail, voiced_end-b+.08))
                word['end'] = round(b+trail, 5)
            previous = b
    return dict(words=result, speech=speech, retries=spans, differences=audit)
