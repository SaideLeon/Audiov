import { NextRequest, NextResponse } from 'next/server';
import { MAX_AUDIO_UPLOAD_BYTES } from '@/lib/groq-transcription';
import { createProjectZip } from '@/lib/zip-generator';

export const runtime = 'nodejs';

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get('content-type') || '';
    let wavBuffer: Buffer;
    let srt = '';
    let title = '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const audioFile = formData.get('audio');
      const srtField = formData.get('srt');
      const titleField = formData.get('title');

      if (!(audioFile instanceof Blob)) {
        return NextResponse.json(
          { error: 'Arquivo de áudio obrigatório para exportação.' },
          { status: 400 }
        );
      }
      if (audioFile.size > MAX_AUDIO_UPLOAD_BYTES) {
        return NextResponse.json(
          { error: 'O arquivo de áudio excede o limite de exportação de 100 MB.' },
          { status: 413 }
        );
      }
      if (typeof srtField !== 'string' || !srtField.trim()) {
        return NextResponse.json(
          { error: 'O conteúdo das legendas SRT é obrigatório para exportação.' },
          { status: 400 }
        );
      }

      wavBuffer = Buffer.from(await audioFile.arrayBuffer());
      srt = srtField;
      if (typeof titleField === 'string') {
        title = titleField;
      }
    } else {
      const body = await req.json().catch(() => null);
      if (
        !body ||
        typeof body !== 'object' ||
        typeof body.audioBase64 !== 'string' ||
        typeof body.srt !== 'string'
      ) {
        return NextResponse.json(
          { error: 'Dados inválidos para exportação do projeto ZIP.' },
          { status: 400 }
        );
      }
      wavBuffer = Buffer.from(body.audioBase64, 'base64');
      srt = body.srt;
      if (typeof body.title === 'string') {
        title = body.title;
      }
    }

    const { zipBytes, filename } = await createProjectZip(wavBuffer, srt, title);
    const zipBlob = new Blob([new Uint8Array(zipBytes)], { type: 'application/zip' });

    return new NextResponse(zipBlob, {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Erro inesperado ao gerar o arquivo ZIP.';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
