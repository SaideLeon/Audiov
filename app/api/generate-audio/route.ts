import { NextRequest, NextResponse } from 'next/server';
import { generateGeminiTts } from '@/lib/google-tts';
import { generateProjectTitle } from '@/lib/text-reviewer';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== 'object') {
      return NextResponse.json(
        { error: 'Corpo da requisição inválido.' },
        { status: 400 }
      );
    }

    const { text, language, voice, style } = body as {
      text?: unknown;
      language?: unknown;
      voice?: unknown;
      style?: unknown;
    };

    if (typeof text !== 'string' || typeof language !== 'string' || typeof voice !== 'string') {
      return NextResponse.json(
        { error: 'Parâmetros obrigatórios ausentes: text, language e voice.' },
        { status: 400 }
      );
    }

    const [result, projectTitle] = await Promise.all([
      generateGeminiTts({
        text,
        language,
        voice,
        style: typeof style === 'string' ? style : undefined,
      }),
      generateProjectTitle(text, language),
    ]);

    return NextResponse.json({
      audioBase64: result.wavBuffer.toString('base64'),
      mimeType: result.mimeType,
      durationSeconds: result.durationSeconds,
      sizeBytes: result.wavBuffer.length,
      projectTitle,
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Erro inesperado ao gerar áudio com Gemini TTS.';

    const lower = message.toLowerCase();
    const status =
      lower.includes('não configurada') || lower.includes('api_key')
        ? 500
        : lower.includes('inválid') || lower.includes('vazio') || lower.includes('excede')
          ? 400
          : lower.includes('429') || lower.includes('resource_exhausted')
            ? 429
            : 500;

    return NextResponse.json({ error: message }, { status });
  }
}
