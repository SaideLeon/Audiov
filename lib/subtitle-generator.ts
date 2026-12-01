import type { TranscriptionSegment, TranscriptionWord } from './tts-options';

export type SubtitleMode = 'word' | 'segment';

function formatSrtTimestamp(seconds: number): string {
  const safeSeconds = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safeSeconds * 1000);

  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  const mmm = String(ms).padStart(3, '0');

  return `${hh}:${mm}:${ss},${mmm}`;
}

function buildSegmentsFromWords(words: TranscriptionWord[]): TranscriptionSegment[] {
  if (!words.length) return [];

  const segments: TranscriptionSegment[] = [];
  let currentWords: TranscriptionWord[] = [];

  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    currentWords.push(word);

    const endsSentence = /[.!?…]$/.test(word.word);
    const reachedMaxWords = currentWords.length >= 12;
    const isLast = i === words.length - 1;

    if (endsSentence || reachedMaxWords || isLast) {
      const start = currentWords[0].start;
      const end = Math.max(start + 0.2, currentWords[currentWords.length - 1].end);
      const text = currentWords
        .map((w) => w.word)
        .join(' ')
        .replace(/\s+([,.;:!?…])/g, '$1')
        .trim();

      if (text) {
        segments.push({
          id: segments.length + 1,
          start,
          end,
          text,
        });
      }
      currentWords = [];
    }
  }

  return segments;
}

export function generateSegmentSrt(
  segments: TranscriptionSegment[],
  words: TranscriptionWord[] = []
): string {
  const sourceSegments =
    segments && segments.length > 0 ? segments : buildSegmentsFromWords(words);

  if (sourceSegments.length === 0) {
    return '';
  }

  const normalized: TranscriptionSegment[] = [];
  let previousEnd = 0;

  for (const seg of sourceSegments) {
    const text = seg.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;

    const start = Math.max(previousEnd, seg.start);
    const end = Math.max(start + 0.1, seg.end);
    previousEnd = end;

    normalized.push({
      id: normalized.length + 1,
      start,
      end,
      text,
    });
  }

  return (
    normalized
      .map(
        (seg, index) =>
          `${index + 1}\n${formatSrtTimestamp(seg.start)} --> ${formatSrtTimestamp(seg.end)}\n${seg.text}`
      )
      .join('\n\n') + '\n'
  );
}

export function generateWordByWordSrt(
  words: TranscriptionWord[],
  segments: TranscriptionSegment[] = []
): string {
  if (!words || words.length === 0) {
    return generateSegmentSrt(segments, []);
  }

  const mergedWords: TranscriptionWord[] = [];
  for (const item of words) {
    const token = item.word.replace(/\s+/g, ' ').trim();
    if (!token) continue;

    // If Whisper emits a standalone punctuation token, attach it to the previous word
    if (/^[,.;:!?…]+$/.test(token) && mergedWords.length > 0) {
      const prev = mergedWords[mergedWords.length - 1];
      prev.word = `${prev.word}${token}`;
      prev.end = Math.max(prev.end, item.end);
      continue;
    }

    mergedWords.push({
      word: token,
      start: item.start,
      end: item.end,
    });
  }

  if (mergedWords.length === 0) {
    return generateSegmentSrt(segments, []);
  }

  const cues: Array<{ start: number; end: number; text: string }> = [];
  let previousEnd = 0;

  for (const w of mergedWords) {
    const start = Math.max(previousEnd, w.start);
    const end = Math.max(start + 0.05, w.end);
    previousEnd = end;

    cues.push({
      start,
      end,
      text: w.word,
    });
  }

  return (
    cues
      .map(
        (cue, index) =>
          `${index + 1}\n${formatSrtTimestamp(cue.start)} --> ${formatSrtTimestamp(cue.end)}\n${cue.text}`
      )
      .join('\n\n') + '\n'
  );
}

export function generateSrt(
  segments: TranscriptionSegment[],
  words: TranscriptionWord[] = [],
  mode: SubtitleMode = 'word'
): string {
  if (mode === 'word') {
    return generateWordByWordSrt(words, segments);
  }
  return generateSegmentSrt(segments, words);
}
