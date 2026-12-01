import { NextRequest, NextResponse } from 'next/server';
import { MAX_AUDIO_UPLOAD_BYTES, transcribeWithGroq } from '@/lib/groq-transcription';
import { generateSrt } from '@/lib/subtitle-generator';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') || '';
    let wavBuffer: Buffer;
    let language = 'pt';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const audioFile = formData.get('audio');
      const langField = formData.get('language');

      if (!(audioFile instanceof Blob)) {
        return NextResponse.json(
          { error: 'Arquivo de áudio WAV obrigatório no campo "audio".' },
          { status: 400 }
        );
      }

      if (audioFile.size === 0) {
        return NextResponse.json(
          { error: 'O arquivo de áudio enviado está vazio.' },
          { status: 400 }
        );
      }

      if (audioFile.size > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: 'O arquivo de áudio excede o limite máximo de 100 MB.' },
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
          { error: 'Envie o áudio via multipart/form-data ("audio") ou JSON ("audioBase64").' },
          { status: 400 }
        );
      }
      if (typeof body.language === 'string' && body.language.trim()) {
        language = body.language.trim();
      }
      wavBuffer = Buffer.from(body.audioBase64, 'base64');
      if (wavBuffer.length > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: 'O arquivo de áudio excede o limite máximo de 100 MB.' },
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
    const message =
      error instanceof Error
        ? error.message
        : 'Erro inesperado ao transcrever o áudio com a API da Groq.';

    const lower = message.toLowerCase();
    const status =
      lower.includes('não configurada')
        ? 500
        : lower.includes('inválid') || lower.includes('vazio')
          ? 400
          : lower.includes('excede') || lower.includes('413')
            ? 413
            : lower.includes('429')
              ? 429
              : 500;

    return NextResponse.json({ error: message }, { status });
  }
}
