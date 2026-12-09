import { NextRequest, NextResponse } from 'next/server';
import {
  GroqTranscriptionError,
  MAX_AUDIO_UPLOAD_BYTES,
  normalizeGroqError,
  transcribeWithGroq,
} from '@/lib/groq-transcription';
import { generateSrt } from '@/lib/subtitle-generator';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function isBlobLike(value: unknown): value is Blob {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Blob).arrayBuffer === 'function' &&
    typeof (value as Blob).size === 'number'
  );
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') || '';
    let wavBuffer: Buffer;
    let language = 'pt';

    if (contentType.includes('multipart/form-data')) {
      let formData: FormData;
      try {
        formData = await req.formData();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return NextResponse.json(
          {
            error: `Falha ao ler o envio multipart/form-data no servidor: ${msg}`,
            stage: 'request_parse',
          },
          { status: 400 }
        );
      }

      const audioFile = formData.get('audio');
      const langField = formData.get('language');

      if (!isBlobLike(audioFile)) {
        return NextResponse.json(
          {
            error: 'Arquivo de áudio WAV obrigatório no campo "audio".',
            stage: 'validation',
          },
          { status: 400 }
        );
      }

      if (audioFile.size === 0) {
        return NextResponse.json(
          {
            error: 'O arquivo de áudio enviado está vazio.',
            stage: 'validation',
          },
          { status: 400 }
        );
      }

      if (audioFile.size > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          {
            error: 'O arquivo de áudio excede o limite máximo de 100 MB.',
            stage: 'validation',
          },
          { status: 413 }
        );
      }

      if (typeof langField === 'string' && langField.trim()) {
        language = langField.trim();
      }

      const arrayBuffer = await audioFile.arrayBuffer();
      wavBuffer = Buffer.from(arrayBuffer);
    } else {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== 'object' || typeof body.audioBase64 !== 'string') {
        return NextResponse.json(
          {
            error: 'Envie o áudio via multipart/form-data ("audio") ou JSON ("audioBase64").',
            stage: 'request_parse',
          },
          { status: 400 }
        );
      }
      if (typeof body.language === 'string' && body.language.trim()) {
        language = body.language.trim();
      }
      wavBuffer = Buffer.from(body.audioBase64, 'base64');
      if (wavBuffer.length > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          {
            error: 'O arquivo de áudio excede o limite máximo de 100 MB.',
            stage: 'validation',
          },
          { status: 413 }
        );
      }
    }

    const transcription = await transcribeWithGroq(wavBuffer, language);
    const srt = generateSrt(transcription.segments, transcription.words, 'word');
    const srtSegments = generateSrt(transcription.segments, transcription.words, 'segment');

    return NextResponse.json({
      text: transcription.text,
      language: transcription.language,
      duration: transcription.duration,
      segments: transcription.segments,
      words: transcription.words,
      srt,
      srtSegments,
    });
  } catch (error) {
    const normalized =
      error instanceof GroqTranscriptionError
        ? error
        : normalizeGroqError(error, 'transcrição');

    const status =
      normalized.statusCode >= 400 && normalized.statusCode <= 599
        ? normalized.statusCode
        : 500;

    console.error('[api/transcribe] Error:', {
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
