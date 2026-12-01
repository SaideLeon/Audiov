import { NextRequest, NextResponse } from 'next/server';
import { transcribeDictationAudio } from '@/lib/groq-transcription';
import { reviewDictatedText } from '@/lib/text-reviewer';

export const runtime = 'nodejs';

const MAX_DICTATION_BYTES = 23 * 1024 * 1024;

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
    const formData = await req.formData();
    const audioFile = formData.get('audio');
    const langField = formData.get('language');

    if (!(audioFile instanceof Blob)) {
      return NextResponse.json(
        { error: 'Gravação de áudio obrigatória no campo "audio".' },
        { status: 400 }
      );
    }

    if (audioFile.size === 0) {
      return NextResponse.json(
        { error: 'A gravação de áudio está vazia.' },
        { status: 400 }
      );
    }

    if (audioFile.size > MAX_DICTATION_BYTES) {
      return NextResponse.json(
        { error: 'A gravação excede o limite máximo de 23 MB.' },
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
    const message =
      error instanceof Error
        ? error.message
        : 'Erro inesperado ao transcrever e revisar o texto gravado.';

    const lower = message.toLowerCase();
    const status =
      lower.includes('não configurada')
        ? 500
        : lower.includes('vazia') || lower.includes('inválid') || lower.includes('nenhuma fala')
          ? 400
          : lower.includes('excede') || lower.includes('413')
            ? 413
            : lower.includes('429')
              ? 429
              : 500;

    return NextResponse.json({ error: message }, { status });
  }
}
