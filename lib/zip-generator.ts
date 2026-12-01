import JSZip from 'jszip';
import { sanitizeProjectTitle } from './text-reviewer';

export interface ProjectZipResult {
  zipBytes: Uint8Array;
  filename: string;
  folderName: string;
}

export async function createProjectZip(
  wavBuffer: Buffer,
  srtContent: string,
  projectTitle?: string
): Promise<ProjectZipResult> {
  if (!wavBuffer || wavBuffer.length === 0) {
    throw new Error('O arquivo audio.wav é obrigatório para gerar o ZIP.');
  }

  if (!srtContent || !srtContent.trim()) {
    throw new Error('O arquivo legendas.srt está vazio e não pode ser empacotado.');
  }

  const folderName = sanitizeProjectTitle(projectTitle || 'Meu_Projeto');
  const filename = `${folderName}.zip`;

  const zip = new JSZip();
  const rootFolder = zip.folder(folderName);

  if (!rootFolder) {
    throw new Error('Não foi possível inicializar a estrutura do arquivo ZIP.');
  }

  // Include EXCLUSIVELY audio.wav and legendas.srt (UTF-8) inside <folderName>/
  rootFolder.file('audio.wav', wavBuffer, { binary: true });
  rootFolder.file('legendas.srt', Buffer.from(srtContent, 'utf-8'), {
    binary: true,
  });

  const zipBytes = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });

  return {
    zipBytes,
    filename,
    folderName,
  };
}
