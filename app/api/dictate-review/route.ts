import { NextRequest, NextResponse } from 'next/server';
import {
  GroqTranscriptionError,
  normalizeGroqError,
  transcribeDictationAudio,
} from '@/lib/groq-transcription';
import { reviewDictatedText } from '@/lib/text-reviewer';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_DICTATION_BYTES = 23 * 1024 * 1024;

function isBlobLike(value: unknown): value is Blob {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Blob).arrayBuffer === 'function' &&
    typeof (value as Blob).size === 'number'
  );
}

function normalizeAudioExtension(mimeType: string): { ext: string; cleanMime: string } {
  const baseMime = mimeType.split(';')[0].trim().toLowerCase();
  if (baseMime.includes('webm')) return { ext: 'webm', cleanMime: 'audio/webm' };
  if (baseMime.includes('mp4') || baseMime.includes('m4a'))
    return { ext: 'mp4', cleanMime: 'audio/mp4' };
  if (baseMime.includes('ogg')) return { ext: 'ogg', cleanMime: 'audio/ogg' };
  if (baseMime.includes('wav')) return { ext: 'wav', cleanMime: 'audio/wav' };
  if (baseMime.includes('mpeg') || baseMime.includes('mp3'))
    return { ext: 'mp3', cleanMime: 'audio/mpeg' };
  return { ext: 'webm', cleanMime: 'audio/webm' };
}

export async function POST(req: NextRequest) {
  try {
    let formData: FormData;
    try {
      formData = await req.formData();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return NextResponse.json(
        {
          error: `Falha ao ler gravação enviada ao servidor: ${msg}`,
          stage: 'request_parse',
        },
        { status: 400 }
      );
    }

    const audioFile = formData.get('audio');
    const langField = formData.get('language');

    if (!isBlobLike(audioFile)) {
      return NextResponse.json(
        { error: 'Gravação de áudio obrigatória no campo "audio".', stage: 'validation' },
        { status: 400 }
      );
    }

    if (audioFile.size === 0) {
      return NextResponse.json(
        { error: 'A gravação de áudio está vazia.', stage: 'validation' },
        { status: 400 }
      );
    }

    if (audioFile.size > MAX_DICTATION_BYTES) {
      return NextResponse.json(
        { error: 'A gravação excede o limite máximo de 23 MB.', stage: 'validation' },
        { status: 413 }
      );
    }

    const language =
      typeof langField === 'string' && langField.trim() ? langField.trim() : 'pt';

    const { ext, cleanMime } = normalizeAudioExtension(audioFile.type || 'audio/webm');
    const buffer = Buffer.from(await audioFile.arrayBuffer());

    // Step 1: Transcribe spoken audio via Groq Whisper
    const rawText = await transcribeDictationAudio(
      buffer,
      cleanMime,
      `dictation.${ext}`,
      language
    );

    // Step 2: Mandatory review pass via Gemini reviewer model (structures & punctuates without changing user's words)
    const reviewedText = await reviewDictatedText(rawText, language);

    return NextResponse.json({
      rawText,
      reviewedText,
    });
  } catch (error) {
    const normalized =
      error instanceof GroqTranscriptionError
        ? error
        : error instanceof Error &&
            (error.message.includes('GEMINI') || error.message.includes('revisor'))
          ? new GroqTranscriptionError(error.message, { statusCode: 500, stage: 'reviewer' })
          : normalizeGroqError(error, 'ditado');

    const status =
      normalized.statusCode >= 400 && normalized.statusCode <= 599
        ? normalized.statusCode
        : 500;

    console.error('[api/dictate-review] Error:', {
      stage: normalized.stage,
      statusCode: status,
      message: normalized.message,
      details: normalized.details,
    });

    return NextResponse.json(
      {
        error: normalized.message,
        stage: normalized.stage,
        statusCode: status,
        ...(normalized.details ? { details: normalized.details } : {}),
      },
      { status }
    );
  }
}
