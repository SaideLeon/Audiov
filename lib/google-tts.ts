import { GoogleGenAI } from '@google/genai';
import {
  GEMINI_TTS_VOICES,
  MAX_TEXT_LENGTH,
  NARRATION_STYLES,
  SUPPORTED_LANGUAGES,
} from './tts-options';

const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const DEFAULT_SAMPLE_RATE = 24000;
const DEFAULT_CHANNELS = 1;
const DEFAULT_BITS_PER_SAMPLE = 16;

export interface GenerateTtsParams {
  text: string;
  language: string;
  voice: string;
  style?: string;
}

export interface GenerateTtsResult {
  wavBuffer: Buffer;
  durationSeconds: number;
  mimeType: 'audio/wav';
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chave da API do Google Gemini não configurada no servidor (GEMINI_API_KEY / GOOGLE_API_KEY).'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isWavBuffer(buffer: Buffer): boolean {
  return (
    buffer.length >= 44 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE'
  );
}

function wrapPcmInWav(
  pcmData: Buffer,
  sampleRate = DEFAULT_SAMPLE_RATE,
  channels = DEFAULT_CHANNELS,
  bitsPerSample = DEFAULT_BITS_PER_SAMPLE
): Buffer {
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // Subchunk1Size (16 for PCM)
  header.writeUInt16LE(1, 20); // AudioFormat (1 = PCM)
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]);
}

export function getWavDurationSeconds(wavBuffer: Buffer): number {
  if (!isWavBuffer(wavBuffer)) {
    return 0;
  }

  let offset = 12;
  let byteRate = DEFAULT_SAMPLE_RATE * DEFAULT_CHANNELS * (DEFAULT_BITS_PER_SAMPLE / 8);
  let dataSize = 0;

  while (offset + 8 <= wavBuffer.length) {
    const chunkId = wavBuffer.toString('ascii', offset, offset + 4);
    const chunkSize = wavBuffer.readUInt32LE(offset + 4);

    if (chunkId === 'fmt ' && offset + 28 <= wavBuffer.length) {
      byteRate = wavBuffer.readUInt32LE(offset + 16) || byteRate;
    } else if (chunkId === 'data') {
      dataSize = chunkSize;
      break;
    }

    offset += 8 + chunkSize + (chunkSize % 2);
  }

  if (dataSize === 0) {
    dataSize = Math.max(0, wavBuffer.length - 44);
  }

  return byteRate > 0 ? Number((dataSize / byteRate).toFixed(2)) : 0;
}

export async function generateGeminiTts(params: GenerateTtsParams): Promise<GenerateTtsResult> {
  const text = params.text?.trim() ?? '';
  if (!text) {
    throw new Error('O texto para narração não pode estar vazio.');
  }
  if (text.length > MAX_TEXT_LENGTH) {
    throw new Error(`O texto excede o limite máximo de ${MAX_TEXT_LENGTH} caracteres.`);
  }

  const languageInfo = SUPPORTED_LANGUAGES.find((l) => l.code === params.language);
  if (!languageInfo) {
    throw new Error('Idioma selecionado inválido.');
  }

  const voiceInfo = GEMINI_TTS_VOICES.find((v) => v.id === params.voice);
  if (!voiceInfo) {
    throw new Error('Voz selecionada inválida.');
  }

  const presetStyle = NARRATION_STYLES.find((s) => s.id === params.style);
  const styleText =
    presetStyle && presetStyle.id !== 'custom'
      ? presetStyle.instruction
      : (params.style || '').trim() || 'Clear, natural, balanced studio narration';

  const languageDirective =
    languageInfo.code === 'pt'
      ? 'Speak naturally in Brazilian Portuguese (pt-BR) with an authentic Brazilian accent and cadence. Never use European Portuguese (pt-PT).'
      : `Speak naturally in ${languageInfo.promptName}.`;

  const combinedStyle = `${styleText}. ${languageDirective}`;

  const ai = getGeminiClient();

  const response = await ai.models.generateContent({
    model: TTS_MODEL,
    contents: [
      {
        role: 'user',
        parts: [
          {
            text,
            speechMetadata: {
              style: combinedStyle,
            },
          },
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        ...(languageInfo.ttsLanguageCode
          ? { languageCode: languageInfo.ttsLanguageCode }
          : {}),
        voiceConfig: {
          prebuiltVoiceConfig: {
            voiceName: voiceInfo.id,
          },
        },
      },
    },
  });

  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const audioPart = parts.find((p) => p.inlineData?.data);

  if (!audioPart?.inlineData?.data) {
    throw new Error('O modelo Gemini TTS não retornou dados de áudio válidos.');
  }

  const rawBuffer = Buffer.from(audioPart.inlineData.data, 'base64');
  if (rawBuffer.length === 0) {
    throw new Error('O áudio retornado pelo Gemini TTS está vazio.');
  }

  const wavBuffer = isWavBuffer(rawBuffer) ? rawBuffer : wrapPcmInWav(rawBuffer);
  const durationSeconds = getWavDurationSeconds(wavBuffer);

  return {
    wavBuffer,
    durationSeconds,
    mimeType: 'audio/wav',
  };
}
