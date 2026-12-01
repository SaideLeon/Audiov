import JSZip from 'jszip';

export async function createProjectZip(
  wavBuffer: Buffer,
  srtContent: string
): Promise<Uint8Array> {
  if (!wavBuffer || wavBuffer.length === 0) {
    throw new Error('O arquivo audio.wav é obrigatório para gerar o ZIP.');
  }

  if (!srtContent || !srtContent.trim()) {
    throw new Error('O arquivo legendas.srt está vazio e não pode ser empacotado.');
  }

  const zip = new JSZip();
  const rootFolder = zip.folder('Meu_Projeto');

  if (!rootFolder) {
    throw new Error('Não foi possível inicializar a estrutura do arquivo ZIP.');
  }

  // Include EXCLUSIVELY audio.wav and legendas.srt (UTF-8) inside Meu_Projeto/
  rootFolder.file('audio.wav', wavBuffer, { binary: true });
  rootFolder.file('legendas.srt', Buffer.from(srtContent, 'utf-8'), {
    binary: true,
  });

  return zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}
