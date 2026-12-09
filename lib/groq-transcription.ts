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

export class GroqTranscriptionError extends Error {
  readonly statusCode: number;
  readonly stage: string;
  readonly details?: string;

  constructor(
    message: string,
    options: { statusCode?: number; stage?: string; details?: string; cause?: unknown } = {}
  ) {
    super(message);
    this.name = 'GroqTranscriptionError';
    this.statusCode = options.statusCode ?? 500;
    this.stage = options.stage ?? 'groq_api';
    this.details = options.details;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

function maskSecrets(input: string): string {
  return input.replace(/gsk_[A-Za-z0-9_-]{8,}/g, 'gsk_***');
}

function extractErrorCauseChain(error: unknown): string | undefined {
  const parts: string[] = [];
  let current: unknown = error;
  const seen = new Set<unknown>();

  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    if (seen.has(current)) break;
    seen.add(current);

    const rec = current as {
      code?: unknown;
      errno?: unknown;
      syscall?: unknown;
      hostname?: unknown;
      message?: unknown;
      cause?: unknown;
    };

    const meta: string[] = [];
    if (typeof rec.code === 'string' && rec.code) meta.push(rec.code);
    if (typeof rec.syscall === 'string' && rec.syscall) meta.push(rec.syscall);
    if (typeof rec.hostname === 'string' && rec.hostname) meta.push(rec.hostname);

    const msg = typeof rec.message === 'string' ? rec.message.trim() : '';
    if (depth > 0 && (msg || meta.length > 0)) {
      const piece = [meta.join('/'), msg].filter(Boolean).join(': ');
      if (piece && !parts.includes(piece)) {
        parts.push(piece);
      }
    } else if (depth === 0 && meta.length > 0) {
      parts.push(meta.join('/'));
    }

    current = rec.cause;
  }

  return parts.length > 0 ? maskSecrets(parts.join(' -> ')) : undefined;
}

function extractGroqBodyMessage(errorBody: unknown): string | undefined {
  if (!errorBody) return undefined;
  if (typeof errorBody === 'string') return errorBody.trim() || undefined;
  if (typeof errorBody === 'object') {
    const rec = errorBody as {
      message?: unknown;
      error?: unknown;
      code?: unknown;
      type?: unknown;
    };
    if (rec.error && typeof rec.error === 'object') {
      const nested = rec.error as { message?: unknown; code?: unknown; type?: unknown };
      const nestedMsg =
        typeof nested.message === 'string' ? nested.message.trim() : undefined;
      const meta = [nested.type, nested.code]
        .filter((v): v is string => typeof v === 'string' && v.length > 0)
        .join('/');
      if (nestedMsg) {
        return meta ? `${nestedMsg} [${meta}]` : nestedMsg;
      }
    }
    if (typeof rec.error === 'string' && rec.error.trim()) {
      return rec.error.trim();
    }
    if (typeof rec.message === 'string' && rec.message.trim()) {
      return rec.message.trim();
    }
    try {
      return JSON.stringify(errorBody);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function normalizeGroqError(error: unknown, contextLabel = 'transcrição'): GroqTranscriptionError {
  if (error instanceof GroqTranscriptionError) {
    return error;
  }

  if (error instanceof Groq.APIConnectionTimeoutError) {
    const causeDetail = extractErrorCauseChain(error);
    return new GroqTranscriptionError(
      `Tempo limite esgotado ao conectar à API da Groq durante a ${contextLabel}.${causeDetail ? ` Causa: ${causeDetail}` : ''}`,
      {
        statusCode: 504,
        stage: 'groq_connection',
        details: causeDetail,
        cause: error,
      }
    );
  }

  if (error instanceof Groq.APIConnectionError) {
    const causeDetail = extractErrorCauseChain(error);
    const baseMsg = maskSecrets(error.message || 'Connection error.');
    return new GroqTranscriptionError(
      `Falha de conexão com a API da Groq (${baseMsg})${causeDetail ? ` — ${causeDetail}` : ''}.`,
      {
        statusCode: 502,
        stage: 'groq_connection',
        details: causeDetail || baseMsg,
        cause: error,
      }
    );
  }

  if (error instanceof Groq.APIError) {
    const status = typeof error.status === 'number' ? error.status : 502;
    const bodyMessage = extractGroqBodyMessage(error.error);
    const rawMsg = maskSecrets(bodyMessage || error.message || `HTTP ${status}`);
    const requestId =
      error.headers && typeof error.headers.get === 'function'
        ? error.headers.get('x-request-id') || undefined
        : undefined;

    let friendlyPrefix = `Erro da API Groq (HTTP ${status})`;
    if (status === 401) {
      friendlyPrefix = 'Chave da API da Groq inválida ou recusada (HTTP 401)';
    } else if (status === 403) {
      friendlyPrefix = 'Acesso bloqueado ou sem permissão na API da Groq (HTTP 403)';
    } else if (status === 400 || status === 422) {
      friendlyPrefix = `Requisição rejeitada pela API da Groq (HTTP ${status})`;
    } else if (status === 413) {
      friendlyPrefix = 'Arquivo de áudio excede o limite aceito pela Groq (HTTP 413)';
    } else if (status === 429) {
      friendlyPrefix = 'Limite de taxa ou cota da API da Groq atingido (HTTP 429)';
    } else if (status >= 500) {
      friendlyPrefix = `Serviço da Groq indisponível no momento (HTTP ${status})`;
    }

    const detailsParts = [rawMsg];
    if (requestId) detailsParts.push(`request-id: ${requestId}`);

    return new GroqTranscriptionError(`${friendlyPrefix}: ${rawMsg}`, {
      statusCode: status,
      stage: 'groq_api',
      details: detailsParts.join(' | '),
      cause: error,
    });
  }

  if (error instanceof Error) {
    const causeDetail = extractErrorCauseChain(error);
    const cleanMsg = maskSecrets(error.message || 'Erro desconhecido.');
    return new GroqTranscriptionError(
      causeDetail && !cleanMsg.includes(causeDetail)
        ? `${cleanMsg} (${causeDetail})`
        : cleanMsg,
      {
        statusCode: 500,
        stage: 'groq_internal',
        details: causeDetail,
        cause: error,
      }
    );
  }

  return new GroqTranscriptionError(
    `Erro inesperado na Groq durante a ${contextLabel}: ${maskSecrets(String(error))}`,
    {
      statusCode: 500,
      stage: 'groq_unknown',
    }
  );
}

function getGroqClient(): Groq {
  const rawKey = process.env.GROQ_API_KEY;
  const apiKey = rawKey ? rawKey.trim().replace(/^["']|["']$/g, '') : '';
  if (!apiKey) {
    throw new GroqTranscriptionError(
      'Chave da API da Groq não configurada no servidor (GROQ_API_KEY). Configure a variável de ambiente GROQ_API_KEY nas configurações/secrets do ambiente de produção.',
      {
        statusCode: 500,
        stage: 'config',
        details: 'process.env.GROQ_API_KEY ausente ou vazia',
      }
    );
  }
  return new Groq({
    apiKey,
    timeout: 120_000,
    maxRetries: 2,
  });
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
    throw new GroqTranscriptionError('O arquivo de áudio para transcrição está vazio.', {
      statusCode: 400,
      stage: 'validation',
    });
  }

  if (wavBuffer.length > MAX_AUDIO_UPLOAD_BYTES) {
    throw new GroqTranscriptionError(
      'O arquivo de áudio excede o limite máximo suportado de 100 MB.',
      {
        statusCode: 413,
        stage: 'validation',
      }
    );
  }

  const languageInfo = SUPPORTED_LANGUAGES.find((l) => l.code === language);
  if (!languageInfo) {
    throw new GroqTranscriptionError(`Idioma inválido para transcrição: "${language}".`, {
      statusCode: 400,
      stage: 'validation',
    });
  }

  const groq = getGroqClient();
  let chunks: Array<{ buffer: Buffer; offsetSeconds: number; durationSeconds: number }>;
  try {
    chunks = splitWavIntoChunks(wavBuffer);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Falha ao analisar cabeçalho WAV.';
    throw new GroqTranscriptionError(msg, {
      statusCode: 400,
      stage: 'wav_parse',
      cause: err,
    });
  }

  const combinedTextParts: string[] = [];
  const combinedSegments: TranscriptionSegment[] = [];
  const combinedWords: TranscriptionWord[] = [];
  let totalDuration = 0;
  let detectedLanguage = languageInfo.code;

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    let rawResponse: GroqVerboseResponse;
    try {
      const file = await toFile(chunk.buffer, `audio_part_${i + 1}.wav`, {
        type: 'audio/wav',
      });

      rawResponse = (await groq.audio.transcriptions.create({
        file,
        model: GROQ_WHISPER_MODEL,
        language: languageInfo.code,
        response_format: 'verbose_json',
        timestamp_granularities: ['word', 'segment'],
        temperature: 0,
      })) as unknown as GroqVerboseResponse;
    } catch (err) {
      const normalized = normalizeGroqError(
        err,
        chunks.length > 1
          ? `transcrição (parte ${i + 1}/${chunks.length})`
          : 'transcrição'
      );
      throw normalized;
    }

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
    throw new GroqTranscriptionError('A gravação de áudio está vazia.', {
      statusCode: 400,
      stage: 'validation',
    });
  }

  if (audioBuffer.length > MAX_CHUNK_BYTES) {
    throw new GroqTranscriptionError(
      'A gravação excede o limite de 23 MB suportado pela transcrição.',
      {
        statusCode: 413,
        stage: 'validation',
      }
    );
  }

  const languageInfo = SUPPORTED_LANGUAGES.find((l) => l.code === language);
  if (!languageInfo) {
    throw new GroqTranscriptionError('Idioma inválido para transcrição do microfone.', {
      statusCode: 400,
      stage: 'validation',
    });
  }

  const groq = getGroqClient();

  let rawResponse: GroqVerboseResponse;
  try {
    const file = await toFile(audioBuffer, filename, { type: mimeType });
    rawResponse = (await groq.audio.transcriptions.create({
      file,
      model: GROQ_WHISPER_MODEL,
      language: languageInfo.code,
      response_format: 'verbose_json',
      temperature: 0,
    })) as unknown as GroqVerboseResponse;
  } catch (err) {
    throw normalizeGroqError(err, 'transcrição do microfone');
  }

  const text = (rawResponse.text ?? '').trim();
  if (!text) {
    throw new GroqTranscriptionError(
      'Não foi possível reconhecer fala no áudio gravado.',
      {
        statusCode: 400,
        stage: 'groq_empty',
      }
    );
  }

  return text;
}

