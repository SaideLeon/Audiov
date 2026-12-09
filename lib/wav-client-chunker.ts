export const MAX_UPLOAD_CHUNK_BYTES = Math.floor(2.5 * 1024 * 1024);

export interface WavUploadChunk {
  blob: Blob;
  offsetSeconds: number;
  durationSeconds: number;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

function buildWavHeader(
  pcmLength: number,
  channels: number,
  sampleRate: number,
  byteRate: number,
  blockAlign: number,
  bitsPerSample: number
): Uint8Array<ArrayBuffer> {
  const buffer = new ArrayBuffer(44);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + pcmLength, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, pcmLength, true);

  return new Uint8Array(buffer);
}

export async function splitWavBlobForUpload(
  wavBlob: Blob,
  maxChunkBytes: number = MAX_UPLOAD_CHUNK_BYTES
): Promise<WavUploadChunk[]> {
  if (wavBlob.size <= maxChunkBytes) {
    return [{ blob: wavBlob, offsetSeconds: 0, durationSeconds: 0 }];
  }

  const arrayBuffer = await wavBlob.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const view = new DataView(arrayBuffer);

  if (
    bytes.byteLength < 44 ||
    readAscii(view, 0, 4) !== 'RIFF' ||
    readAscii(view, 8, 4) !== 'WAVE'
  ) {
    return [{ blob: wavBlob, offsetSeconds: 0, durationSeconds: 0 }];
  }

  let offset = 12;
  let channels = 1;
  let sampleRate = 24000;
  let byteRate = 48000;
  let blockAlign = 2;
  let bitsPerSample = 16;
  let dataOffset = 44;
  let dataSize = Math.max(0, bytes.byteLength - 44);

  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, offset, 4);
    const chunkSize = view.getUint32(offset + 4, true);

    if (chunkId === 'fmt ' && offset + 24 <= bytes.byteLength) {
      channels = view.getUint16(offset + 10, true) || 1;
      sampleRate = view.getUint32(offset + 12, true) || 24000;
      byteRate = view.getUint32(offset + 16, true);
      blockAlign = view.getUint16(offset + 20, true);
      bitsPerSample = view.getUint16(offset + 22, true) || 16;
    } else if (chunkId === 'data') {
      dataOffset = offset + 8;
      dataSize = Math.min(chunkSize, Math.max(0, bytes.byteLength - dataOffset));
      break;
    }

    offset += 8 + chunkSize + (chunkSize % 2);
  }

  const effectiveBlockAlign =
    blockAlign || Math.max(1, channels * Math.floor(bitsPerSample / 8));
  const effectiveByteRate = byteRate || sampleRate * effectiveBlockAlign;
  const maxPcmPerChunk = Math.max(
    effectiveBlockAlign,
    Math.floor((maxChunkBytes - 44) / effectiveBlockAlign) * effectiveBlockAlign
  );

  if (dataSize === 0) {
    return [{ blob: wavBlob, offsetSeconds: 0, durationSeconds: 0 }];
  }

  const chunks: WavUploadChunk[] = [];
  let cursor = 0;

  while (cursor < dataSize) {
    const remaining = dataSize - cursor;
    const sliceLen = Math.min(maxPcmPerChunk, remaining);
    const startByte = dataOffset + cursor;
    const pcmSlice = new Uint8Array(
      arrayBuffer.slice(startByte, startByte + sliceLen)
    );
    const header = buildWavHeader(
      sliceLen,
      channels,
      sampleRate,
      effectiveByteRate,
      effectiveBlockAlign,
      bitsPerSample
    );

    const offsetSeconds = effectiveByteRate > 0 ? cursor / effectiveByteRate : 0;
    const durationSeconds = effectiveByteRate > 0 ? sliceLen / effectiveByteRate : 0;

    chunks.push({
      blob: new Blob([header, pcmSlice], { type: 'audio/wav' }),
      offsetSeconds,
      durationSeconds,
    });

    cursor += sliceLen;
  }

  return chunks;
}

export function sanitizeZipProjectTitle(rawTitle: string): string {
  const normalized = rawTitle
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9\s_-]/g, ' ')
    .trim()
    .replace(/[\s]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .slice(0, 60);

  return normalized || 'Meu_Projeto';
}
