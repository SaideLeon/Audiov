import Groq, { toFile } from 'groq-sdk';
import {
  SUPPORTED_LANGUAGES,
  type TranscriptionResult,
  type TranscriptionSegment,
  type TranscriptionWord,
} from './tts-options';

const GROQ_WHISPER_MODEL = 'whisper-large-v3-turbo';
// Groq free tier limit is 25 MB. Use 23 MB per chunk to leave safe headroom for multipart form framing.
const MAX_CHUNK_BYTES = 23 * 1024 * 1024;
// Absolute max upload limit accepted by this server (100 MB).
export const MAX_AUDIO_UPLOAD_BYTES = 100 * 1024 * 1024;

interface GroqVerboseResponse {
  text: string;
  language?: string;
  duration?: number;
  segments?: Array<{
    id?: number;
    start: number;
    end: number;
    text: string;
  }>;
  words?: Array<{
    word: string;
    start: number;
    end: number;
  }>;
}

interface WavMetadata {
  headerSize: number;
  byteRate: number;
  blockAlign: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataSize: number;
}

function getGroqClient(): Groq {
  const apiKey = process.env.GROQ_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chave da API da Groq não configurada no servidor (GROQ_API_KEY).'
    );
  }
  return new Groq({ apiKey });
}

function parseWavMetadata(wavBuffer: Buffer): WavMetadata {
  if (
    wavBuffer.length < 44 ||
    wavBuffer.toString('ascii', 0, 4) !== 'RIFF' ||
    wavBuffer.toString('ascii', 8, 12) !== 'WAVE'
  ) {
    throw new Error('Formato inválido: o arquivo enviado não é um WAV válido.');
  }

  let offset = 12;
  let channels = 1;
  let sampleRate = 24000;
  let byteRate = 48000;
  let blockAlign = 2;
  let bitsPerSample = 16;
  let dataOffset = 44;
  let dataSize = wavBuffer.length - 44;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);

    if (chunkId === 'fmt ' && offset + 24 <= wavBuffer.length) {
      channels = wavBuffer.readUInt16LE(offset + 10);
      sampleRate = wavBuffer.readUInt32LE(offset + 12);
      byteRate = wavBuffer.readUInt32LE(offset + 16);
      blockAlign = wavBuffer.readUInt16LE(offset + 20);
      bitsPerSample = wavBuffer.readUInt16LE(offset + 22);
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, wavBuffer.length - dataOffset);
      break;
    }

    offset += 8 + chunkSize + (chunkSize % 2);
  }

  return {
    headerSize: 44,
    byteRate: byteRate || sampleRate * channels * (bitsPerSample / 8),
    blockAlign: blockAlign || Math.max(1, channels * (bitsPerSample / 8)),
    channels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataSize,
  };
}

function buildWavChunk(pcmSlice: Buffer, meta: WavMetadata): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmSlice.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(meta.channels, 22);
  header.writeUInt32LE(meta.sampleRate, 24);
  header.writeUInt32LE(meta.byteRate, 28);
  header.writeUInt16LE(meta.blockAlign, 32);
  header.writeUInt16LE(meta.bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmSlice.length, 40);
  return Buffer.concat([header, pcmSlice]);
}

function splitWavIntoChunks(
  wavBuffer: Buffer
): Array<{ buffer: Buffer; offsetSeconds: number; durationSeconds: number }> {
  const meta = parseWavMetadata(wavBuffer);
  if (wavBuffer.length <= MAX_CHUNK_BYTES) {
    const durationSeconds = meta.byteRate > 0 ? meta.dataSize / meta.byteRate : 0;
    return [{ buffer: wavBuffer, offsetSeconds: 0, durationSeconds }];
  }

  const maxPcmPerChunk = Math.floor((MAX_CHUNK_BYTES - 44) / meta.blockAlign) * meta.blockAlign;
  const chunks: Array<{ buffer: Buffer; offsetSeconds: number; durationSeconds: number }> = [];

  let cursor = 0;
  let elapsedSeconds = 0;

  while (cursor < meta.dataSize) {
    const remaining = meta.dataSize - cursor;
    const sliceLen = Math.min(maxPcmPerChunk, remaining);
    const startByte = meta.dataOffset + cursor;
    const pcmSlice = wavBuffer.subarray(startByte, startByte + sliceLen);
    const chunkDuration = meta.byteRate > 0 ? sliceLen / meta.byteRate : 0;

    chunks.push({
      buffer: buildWavChunk(pcmSlice, meta),
      offsetSeconds: elapsedSeconds,
      durationSeconds: chunkDuration,
    });

    cursor += sliceLen;
    elapsedSeconds += chunkDuration;
  }

  return chunks;
}

export async function transcribeWithGroq(
  wavBuffer: Buffer,
  language: string
): Promise<TranscriptionResult> {
  if (!wavBuffer || wavBuffer.length === 0) {
    throw new Error('O arquivo de áudio para transcrição está vazio.');
  }

  if (wavBuffer.length > MAX_AUDIO_UPLOAD_BYTES) {
    throw new Error(
      'O arquivo de áudio excede o limite máximo suportado de 100 MB.'
    );
  }

  const languageInfo = SUPPORTED_LANGUAGES.find((l) => l.code === language);
  if (!languageInfo) {
    throw new Error('Idioma inválido para transcrição.');
  }

  const groq = getGroqClient();
  const chunks = splitWavIntoChunks(wavBuffer);

  const combinedTextParts: string[] = [];
  const combinedSegments: TranscriptionSegment[] = [];
  const combinedWords: TranscriptionWord[] = [];
  let totalDuration = 0;
  let detectedLanguage = languageInfo.code;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const file = await toFile(chunk.buffer, `audio_part_${i + 1}.wav`, {
      type: 'audio/wav',
    });

    const rawResponse = (await groq.audio.transcriptions.create({
      file,
      model: GROQ_WHISPER_MODEL,
      language: languageInfo.code,
      response_format: 'verbose_json',
      timestamp_granularities: ['word', 'segment'],
      temperature: 0,
    })) as unknown as GroqVerboseResponse;

    if (rawResponse.language) {
      detectedLanguage = rawResponse.language;
    }

    if (rawResponse.text?.trim()) {
      combinedTextParts.push(rawResponse.text.trim());
    }

    const offset = chunk.offsetSeconds;
    const segments = rawResponse.segments ?? [];
    for (const seg of segments) {
      const cleaned = seg.text?.trim();
      if (!cleaned) continue;
      combinedSegments.push({
        id: combinedSegments.length + 1,
        start: Number((seg.start + offset).toFixed(3)),
        end: Number((seg.end + offset).toFixed(3)),
        text: cleaned,
      });
    }

    const words = rawResponse.words ?? [];
    for (const w of words) {
      if (!w.word) continue;
      combinedWords.push({
        word: w.word.trim(),
        start: Number((w.start + offset).toFixed(3)),
        end: Number((w.end + offset).toFixed(3)),
      });
    }

    totalDuration += rawResponse.duration ?? chunk.durationSeconds;
  }

  return {
    text: combinedTextParts.join(' ').trim(),
    language: detectedLanguage,
    duration: Number(totalDuration.toFixed(2)),
    segments: combinedSegments,
    words: combinedWords,
  };
}

export async function transcribeDictationAudio(
  audioBuffer: Buffer,
  mimeType: string,
  filename: string,
  language: string
): Promise<string> {
  if (!audioBuffer || audioBuffer.length === 0) {
    throw new Error('A gravação de áudio está vazia.');
  }

  if (audioBuffer.length > MAX_CHUNK_BYTES) {
    throw new Error(
      'A gravação excede o limite de 23 MB suportado pela transcrição.'
    );
  }

  const languageInfo = SUPPORTED_LANGUAGES.find((l) => l.code === language);
  if (!languageInfo) {
    throw new Error('Idioma inválido para transcrição do microfone.');
  }

  const groq = getGroqClient();
  const file = await toFile(audioBuffer, filename, { type: mimeType });

  const rawResponse = (await groq.audio.transcriptions.create({
    file,
    model: GROQ_WHISPER_MODEL,
    language: languageInfo.code,
    response_format: 'verbose_json',
    temperature: 0,
  })) as unknown as GroqVerboseResponse;

  const text = (rawResponse.text ?? '').trim();
  if (!text) {
    throw new Error('Não foi possível reconhecer fala no áudio gravado.');
  }

  return text;
}

