'use client';

import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { motion } from 'motion/react';
import {
  AlertCircle,
  AlignLeft,
  AudioWaveform,
  Captions,
  Check,
  CheckCheck,
  CheckCircle2,
  Clock,
  Download,
  FileArchive,
  FilePenLine,
  FileText,
  ListChecks,
  Loader2,
  Mic,
  Moon,
  RefreshCw,
  Sliders,
  Square,
  Sun,
  Volume2,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import AudioPlayer from './AudioPlayer';
import { generateSrt } from '@/lib/subtitle-generator';
import {
  MAX_UPLOAD_CHUNK_BYTES,
  sanitizeZipProjectTitle,
  splitWavBlobForUpload,
} from '@/lib/wav-client-chunker';
import {
  GEMINI_TTS_VOICES,
  MAX_TEXT_LENGTH,
  NARRATION_STYLES,
  SUPPORTED_LANGUAGES,
  type TranscriptionResult,
  type TranscriptionSegment,
  type TranscriptionWord,
} from '@/lib/tts-options';

type PipelineStep =
  | 'idle'
  | 'generating_audio'
  | 'audio_ready'
  | 'transcribing'
  | 'creating_subtitles'
  | 'ready'
  | 'error';

type LeftPanelTab = 'text' | 'mic' | 'voice';
type RightPanelTab = 'words' | 'text' | 'srt' | 'progress';
type MobilePanelView = 'input' | 'output';

function base64ToBlob(base64: string, mimeType: string): Blob {
  const byteCharacters = atob(base64);
  const byteArrays: Uint8Array<ArrayBuffer>[] = [];
  const sliceSize = 8192;

  for (let offset = 0; offset < byteCharacters.length; offset += sliceSize) {
    const slice = byteCharacters.slice(offset, offset + sliceSize);
    const byteNumbers = new Array<number>(slice.length);
    for (let i = 0; i < slice.length; i++) {
      byteNumbers[i] = slice.charCodeAt(i);
    }
    byteArrays.push(new Uint8Array(byteNumbers));
  }

  return new Blob(byteArrays, { type: mimeType });
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatSegmentTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1).padStart(4, '0');
  return `${String(mins).padStart(2, '0')}:${secs}`;
}

function formatWordTime(seconds: number): string {
  const safe = Math.max(0, Number.isFinite(seconds) ? seconds : 0);
  const totalMs = Math.round(safe * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(ms).padStart(3, '0')}`;
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  const rawText = await res.text().catch(() => '');
  if (rawText) {
    try {
      const parsed = JSON.parse(rawText) as {
        error?: unknown;
        message?: unknown;
        details?: unknown;
        stage?: unknown;
      };
      const primary =
        typeof parsed.error === 'string' && parsed.error.trim()
          ? parsed.error.trim()
          : typeof parsed.message === 'string' && parsed.message.trim()
            ? parsed.message.trim()
            : '';
      const details =
        typeof parsed.details === 'string' && parsed.details.trim()
          ? parsed.details.trim()
          : '';
      if (primary) {
        if (details && !primary.includes(details)) {
          return `${primary} (${details})`;
        }
        return primary;
      }
    } catch {
      const cleanText = rawText
        .replace(/<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 280);
      if (cleanText) {
        return `${fallback} [HTTP ${res.status}]: ${cleanText}`;
      }
    }
  }
  return `${fallback} [HTTP ${res.status}]`;
}

const THEME_STORAGE_KEY = 'ai-audio-studio-theme';
const THEME_EVENT = 'ai-audio-theme-change';

function subscribeTheme(callback: () => void) {
  window.addEventListener(THEME_EVENT, callback);
  window.addEventListener('storage', callback);
  return () => {
    window.removeEventListener(THEME_EVENT, callback);
    window.removeEventListener('storage', callback);
  };
}

function getThemeSnapshot(): boolean {
  return document.documentElement.classList.contains('dark');
}

function getServerThemeSnapshot(): boolean {
  return false;
}

export default function AudioStudio() {
  const isDark = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getServerThemeSnapshot
  );

  const toggleTheme = () => {
    const nextDark = !document.documentElement.classList.contains('dark');
    document.documentElement.classList.toggle('dark', nextDark);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nextDark ? 'dark' : 'light');
    } catch {
      // Ignore storage failures
    }
    window.dispatchEvent(new Event(THEME_EVENT));
  };

  const [text, setText] = useState(
    'A inteligência artificial está transformando a forma como criamos narrações, acelerando a produção de conteúdos com clareza e precisão.'
  );
  const [language, setLanguage] = useState('pt');
  const [voice, setVoice] = useState('Kore');
  const [stylePreset, setStylePreset] = useState('natural');
  const [customStyle, setCustomStyle] = useState('');

  const [leftTab, setLeftTab] = useState<LeftPanelTab>('text');
  const [rightTab, setRightTab] = useState<RightPanelTab>('words');
  const [mobilePanel, setMobilePanel] = useState<MobilePanelView>('input');

  const [step, setStep] = useState<PipelineStep>('idle');
  const [transcribeProgress, setTranscribeProgress] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState<number>(0);
  const [audioSizeBytes, setAudioSizeBytes] = useState<number | null>(null);

  const [transcription, setTranscription] = useState<TranscriptionResult | null>(null);
  const [srtWordContent, setSrtWordContent] = useState<string>('');
  const [srtSegmentContent, setSrtSegmentContent] = useState<string>('');
  const [srtMode, setSrtMode] = useState<'word' | 'segment'>('word');
  const [projectTitle, setProjectTitle] = useState<string>('Meu_Projeto');
  const [isExportingZip, setIsExportingZip] = useState(false);

  const [dictationStatus, setDictationStatus] = useState<
    'idle' | 'recording' | 'reviewing' | 'reviewed'
  >('idle');
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [rawDictationText, setRawDictationText] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const srtContent = srtMode === 'word' ? srtWordContent : srtSegmentContent;

  useEffect(() => {
    return () => {
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
  }, [audioUrl]);

  useEffect(() => {
    return () => {
      if (recordingTimerRef.current) {
        clearInterval(recordingTimerRef.current);
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      }
    };
  }, []);

  const isDictatingOrReviewing =
    dictationStatus === 'recording' || dictationStatus === 'reviewing';

  const isProcessing =
    step === 'generating_audio' ||
    step === 'audio_ready' ||
    step === 'transcribing' ||
    step === 'creating_subtitles';

  const stopRecordingTimer = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
  };

  const stopMicrophoneStream = () => {
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
  };

  const processDictationAudio = async (recordedBlob: Blob, targetLanguage: string) => {
    setDictationStatus('reviewing');
    setErrorMessage(null);

    try {
      if (recordedBlob.size > 3.5 * 1024 * 1024) {
        throw new Error(
          'A gravação de microfone excede o limite de 3,5 MB para envio. Grave trechos mais curtos.'
        );
      }

      const formData = new FormData();
      formData.append('audio', recordedBlob, 'dictation.webm');
      formData.append('language', targetLanguage);

      const res = await fetch('/api/dictate-review', {
        method: 'POST',
        body: formData,
      });

      if (!res.ok) {
        const msg = await readApiError(
          res,
          'Não foi possível transcrever e revisar o texto narrado.'
        );
        throw new Error(msg);
      }

      const data = await res.json().catch(() => null);
      if (typeof data?.reviewedText !== 'string') {
        throw new Error('Resposta inválida ao revisar o texto narrado.');
      }

      setText(data.reviewedText);
      setRawDictationText(typeof data.rawText === 'string' ? data.rawText : null);
      setDictationStatus('reviewed');
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Erro ao processar e revisar a gravação do microfone.';
      setErrorMessage(msg);
      setDictationStatus('idle');
    }
  };

  const handleToggleMicrophone = async () => {
    if (isProcessing || dictationStatus === 'reviewing') return;

    if (dictationStatus === 'recording') {
      stopRecordingTimer();
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        recorder.stop();
      } else {
        stopMicrophoneStream();
        setDictationStatus('idle');
      }
      return;
    }

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setErrorMessage('Seu navegador não suporta captura de áudio pelo microfone.');
      return;
    }

    setErrorMessage(null);
    setRawDictationText(null);
    setRecordingSeconds(0);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;

      const preferredTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/mp4',
        'audio/ogg;codecs=opus',
      ];
      const mimeType =
        preferredTypes.find((type) => MediaRecorder.isTypeSupported(type)) || '';

      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recordedChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        stopRecordingTimer();
        stopMicrophoneStream();
        const finalMime = recorder.mimeType || mimeType || 'audio/webm';
        const recordedBlob = new Blob(recordedChunksRef.current, { type: finalMime });
        recordedChunksRef.current = [];

        if (recordedBlob.size === 0) {
          setErrorMessage('Nenhum áudio foi capturado pelo microfone.');
          setDictationStatus('idle');
          return;
        }

        void processDictationAudio(recordedBlob, language);
      };

      recorder.start(250);
      setDictationStatus('recording');
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch {
      stopMicrophoneStream();
      setDictationStatus('idle');
      setErrorMessage(
        'Permissão de microfone negada ou dispositivo indisponível. Verifique as permissões do navegador.'
      );
    }
  };

  const runTranscription = async (wavBlob: Blob, targetLanguage: string) => {
    setStep('transcribing');
    setTranscribeProgress(null);
    setErrorMessage(null);

    const chunks = await splitWavBlobForUpload(wavBlob, MAX_UPLOAD_CHUNK_BYTES);

    if (chunks.length <= 1) {
      const formData = new FormData();
      formData.append('audio', chunks[0]?.blob ?? wavBlob, 'audio.wav');
      formData.append('language', targetLanguage);

      const transcribeRes = await fetch('/api/transcribe', {
        method: 'POST',
        body: formData,
      });

      if (!transcribeRes.ok) {
        const msg = await readApiError(
          transcribeRes,
          'Falha ao transcrever o áudio com a API da Groq.'
        );
        throw new Error(msg);
      }

      const transcribeData = await transcribeRes.json().catch(() => null);
      if (!transcribeData || typeof transcribeData !== 'object') {
        throw new Error('Resposta inválida recebida do servidor de transcrição.');
      }

      setStep('creating_subtitles');
      setTranscribeProgress(null);

      const result: TranscriptionResult = {
        text: transcribeData.text || '',
        language: transcribeData.language || targetLanguage,
        duration: Number(transcribeData.duration || 0),
        segments: Array.isArray(transcribeData.segments) ? transcribeData.segments : [],
        words: Array.isArray(transcribeData.words) ? transcribeData.words : [],
      };

      const generatedWordSrt: string =
        typeof transcribeData.srt === 'string' ? transcribeData.srt : '';
      const generatedSegmentSrt: string =
        typeof transcribeData.srtSegments === 'string'
          ? transcribeData.srtSegments
          : generatedWordSrt;

      setTranscription(result);
      setSrtWordContent(generatedWordSrt);
      setSrtSegmentContent(generatedSegmentSrt);
      setStep('ready');
      return;
    }

    const combinedTextParts: string[] = [];
    const combinedSegments: TranscriptionSegment[] = [];
    const combinedWords: TranscriptionWord[] = [];
    let totalDuration = 0;
    let detectedLanguage = targetLanguage;

    for (let i = 0; i < chunks.length; i++) {
      const chunk = chunks[i];
      setTranscribeProgress(`parte ${i + 1}/${chunks.length}`);

      const formData = new FormData();
      formData.append('audio', chunk.blob, `audio_part_${i + 1}.wav`);
      formData.append('language', targetLanguage);

      const transcribeRes = await fetch('/api/transcribe', {
        method: 'POST',
        body: formData,
      });

      if (!transcribeRes.ok) {
        const msg = await readApiError(
          transcribeRes,
          `Falha ao transcrever o áudio com a API da Groq (parte ${i + 1}/${chunks.length}).`
        );
        setTranscribeProgress(null);
        throw new Error(msg);
      }

      const partData = await transcribeRes.json().catch(() => null);
      if (!partData || typeof partData !== 'object') {
        setTranscribeProgress(null);
        throw new Error(
          `Resposta inválida recebida do servidor de transcrição (parte ${i + 1}/${chunks.length}).`
        );
      }

      if (typeof partData.language === 'string' && partData.language) {
        detectedLanguage = partData.language;
      }
      if (typeof partData.text === 'string' && partData.text.trim()) {
        combinedTextParts.push(partData.text.trim());
      }

      const offset = chunk.offsetSeconds;
      const partSegments = Array.isArray(partData.segments) ? partData.segments : [];
      for (const seg of partSegments) {
        const cleaned = typeof seg?.text === 'string' ? seg.text.trim() : '';
        if (!cleaned) continue;
        combinedSegments.push({
          id: combinedSegments.length + 1,
          start: Number((Number(seg.start || 0) + offset).toFixed(3)),
          end: Number((Number(seg.end || 0) + offset).toFixed(3)),
          text: cleaned,
        });
      }

      const partWords = Array.isArray(partData.words) ? partData.words : [];
      for (const w of partWords) {
        const wordText = typeof w?.word === 'string' ? w.word.trim() : '';
        if (!wordText) continue;
        combinedWords.push({
          word: wordText,
          start: Number((Number(w.start || 0) + offset).toFixed(3)),
          end: Number((Number(w.end || 0) + offset).toFixed(3)),
        });
      }

      totalDuration += Number(partData.duration || chunk.durationSeconds || 0);
    }

    setStep('creating_subtitles');
    setTranscribeProgress(null);

    const result: TranscriptionResult = {
      text: combinedTextParts.join(' ').trim(),
      language: detectedLanguage,
      duration: Number(totalDuration.toFixed(2)),
      segments: combinedSegments,
      words: combinedWords,
    };

    const generatedWordSrt = generateSrt(combinedSegments, combinedWords, 'word');
    const generatedSegmentSrt = generateSrt(combinedSegments, combinedWords, 'segment');

    setTranscription(result);
    setSrtWordContent(generatedWordSrt);
    setSrtSegmentContent(generatedSegmentSrt);
    setStep('ready');
  };

  const handleGenerateAudioAndSubtitles = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDictatingOrReviewing) {
      setErrorMessage(
        'Aguarde a conclusão da gravação e da revisão pelo modelo revisor antes de gerar o áudio.'
      );
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) {
      setErrorMessage('Insira ou narre um texto antes de gerar o áudio.');
      setStep('error');
      return;
    }

    setErrorMessage(null);
    setTranscription(null);
    setSrtWordContent('');
    setSrtSegmentContent('');
    setStep('generating_audio');
    setMobilePanel('output');

    try {
      const effectiveStyle =
        stylePreset === 'custom' ? customStyle.trim() || 'natural' : stylePreset;

      const audioRes = await fetch('/api/generate-audio', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: trimmed,
          language,
          voice,
          style: effectiveStyle,
        }),
      });

      if (!audioRes.ok) {
        const msg = await readApiError(
          audioRes,
          'Falha ao gerar o áudio com Google Gemini TTS.'
        );
        throw new Error(msg);
      }

      const audioData = await audioRes.json().catch(() => null);
      if (!audioData?.audioBase64) {
        throw new Error('O servidor não retornou dados de áudio válidos.');
      }

      const wavBlob = base64ToBlob(audioData.audioBase64, 'audio/wav');
      const nextUrl = URL.createObjectURL(wavBlob);

      setAudioUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return nextUrl;
      });
      setAudioBlob(wavBlob);
      setAudioDuration(Number(audioData.durationSeconds || 0));
      setAudioSizeBytes(Number(audioData.sizeBytes || wavBlob.size));
      if (typeof audioData.projectTitle === 'string' && audioData.projectTitle.trim()) {
        setProjectTitle(audioData.projectTitle.trim());
      }
      setStep('audio_ready');

      await runTranscription(wavBlob, language);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Ocorreu um erro durante o processamento.';
      setErrorMessage(msg);
      setStep('error');
    }
  };

  const handleRetryTranscription = async () => {
    if (!audioBlob || isProcessing) return;
    try {
      await runTranscription(audioBlob, language);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Não foi possível refazer a transcrição com a Groq.';
      setErrorMessage(msg);
      setStep('error');
    }
  };

  const handleDownloadAudio = () => {
    if (!audioBlob) return;
    triggerBlobDownload(audioBlob, 'audio.wav');
  };

  const handleDownloadSrt = () => {
    if (!srtContent) return;
    const srtBlob = new Blob([srtContent], { type: 'text/plain;charset=utf-8' });
    triggerBlobDownload(srtBlob, 'legendas.srt');
  };

  const createZipInBrowser = async (): Promise<{ blob: Blob; filename: string }> => {
    if (!audioBlob || !srtContent) {
      throw new Error('Áudio ou legendas ausentes para empacotamento.');
    }
    const folderName = sanitizeZipProjectTitle(projectTitle || 'Meu_Projeto');
    const filename = `${folderName}.zip`;

    const zip = new JSZip();
    const folder = zip.folder(folderName);
    if (!folder) {
      throw new Error('Não foi possível criar a pasta do projeto ZIP.');
    }

    const audioBytes = await audioBlob.arrayBuffer();
    folder.file('audio.wav', audioBytes, { binary: true });
    folder.file('legendas.srt', new TextEncoder().encode(srtContent), { binary: true });

    const blob = await zip.generateAsync({
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    return { blob, filename };
  };

  const handleDownloadZip = async () => {
    if (!audioBlob || !srtContent || isExportingZip) return;
    setIsExportingZip(true);
    setErrorMessage(null);

    try {
      if (audioBlob.size <= MAX_UPLOAD_CHUNK_BYTES) {
        const formData = new FormData();
        formData.append('audio', audioBlob, 'audio.wav');
        formData.append('srt', srtContent);
        formData.append('title', projectTitle);

        const exportRes = await fetch('/api/export', {
          method: 'POST',
          body: formData,
        });

        if (exportRes.ok) {
          const disposition = exportRes.headers.get('Content-Disposition') || '';
          const match = disposition.match(/filename="([^"]+)"/);
          const zipFilename = match?.[1] || `${projectTitle || 'Meu_Projeto'}.zip`;

          const zipBlob = await exportRes.blob();
          triggerBlobDownload(zipBlob, zipFilename);
          return;
        }

        if (exportRes.status !== 413) {
          const msg = await readApiError(exportRes, 'Falha ao empacotar arquivo ZIP.');
          throw new Error(msg);
        }
      }

      const { blob, filename } = await createZipInBrowser();
      triggerBlobDownload(blob, filename);
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Erro ao descarregar arquivo ZIP.';
      setErrorMessage(msg);
      setStep('error');
    } finally {
      setIsExportingZip(false);
    }
  };

  const statusIndicator = (() => {
    switch (step) {
      case 'generating_audio':
        return {
          label: 'Gerando áudio...',
          tone: 'text-indigo-700 dark:text-indigo-400',
          icon: (
            <Loader2
              className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400"
              aria-hidden="true"
            />
          ),
        };
      case 'audio_ready':
        return {
          label: 'Áudio gerado com sucesso.',
          tone: 'text-emerald-700 dark:text-emerald-400',
          icon: (
            <CheckCircle2
              className="w-4 h-4 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
          ),
        };
      case 'transcribing':
        return {
          label: transcribeProgress
            ? `Transcrevendo com Groq (${transcribeProgress})...`
            : 'Transcrevendo com Groq...',
          tone: 'text-indigo-700 dark:text-indigo-400',
          icon: (
            <Loader2
              className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400"
              aria-hidden="true"
            />
          ),
        };
      case 'creating_subtitles':
        return {
          label: 'Criando legendas...',
          tone: 'text-indigo-700 dark:text-indigo-400',
          icon: (
            <Loader2
              className="w-4 h-4 animate-spin text-indigo-600 dark:text-indigo-400"
              aria-hidden="true"
            />
          ),
        };
      case 'ready':
        return {
          label: 'Projeto pronto para download.',
          tone: 'text-emerald-700 dark:text-emerald-400',
          icon: (
            <CheckCircle2
              className="w-4 h-4 text-emerald-600 dark:text-emerald-400"
              aria-hidden="true"
            />
          ),
        };
      case 'error':
        return {
          label: 'Erro no processamento',
          tone: 'text-red-700 dark:text-red-400',
          icon: (
            <AlertCircle
              className="w-4 h-4 text-red-600 dark:text-red-400"
              aria-hidden="true"
            />
          ),
        };
      default:
        return {
          label: 'Pronto',
          tone: 'text-slate-600 dark:text-slate-400',
          icon: (
            <Clock
              className="w-4 h-4 text-slate-400 dark:text-slate-500"
              aria-hidden="true"
            />
          ),
        };
    }
  })();

  const stepOrder: Array<{
    key: string;
    label: string;
    done: boolean;
    active: boolean;
  }> = [
    {
      key: 'gen',
      label: 'Gerando áudio...',
      active: step === 'generating_audio',
      done:
        Boolean(audioBlob) &&
        step !== 'generating_audio' &&
        (step === 'audio_ready' ||
          step === 'transcribing' ||
          step === 'creating_subtitles' ||
          step === 'ready'),
    },
    {
      key: 'audio_ok',
      label: 'Áudio gerado com sucesso.',
      active: step === 'audio_ready',
      done:
        Boolean(audioBlob) &&
        (step === 'transcribing' || step === 'creating_subtitles' || step === 'ready'),
    },
    {
      key: 'groq',
      label: 'Transcrevendo com Groq...',
      active: step === 'transcribing',
      done:
        Boolean(transcription) &&
        (step === 'creating_subtitles' || step === 'ready'),
    },
    {
      key: 'srt',
      label: 'Criando legendas...',
      active: step === 'creating_subtitles',
      done: Boolean(srtContent) && step === 'ready',
    },
    {
      key: 'done',
      label: 'Projeto pronto para download.',
      active: false,
      done: Boolean(audioBlob && srtContent) && step === 'ready',
    },
  ];

  const canExport = Boolean(audioBlob && srtContent && !isProcessing);
  const selectedLangLabel =
    SUPPORTED_LANGUAGES.find((l) => l.code === language)?.label ?? language;
  const selectedStyleLabel =
    NARRATION_STYLES.find((s) => s.id === stylePreset)?.label ?? stylePreset;

  return (
    <div className="min-h-screen lg:h-screen flex flex-col bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 lg:overflow-hidden transition-colors">
      {/* Compact Header */}
      <header className="h-14 shrink-0 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-full flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-indigo-600 dark:bg-indigo-500 text-white flex items-center justify-center shrink-0">
              <AudioWaveform className="w-4 h-4" aria-hidden="true" />
            </div>
            <h1 className="text-base font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap">
              AI Audio Studio
            </h1>
          </div>

          {/* Mobile Panel Switcher (< lg) so mobile also avoids long vertical scroll */}
          <div className="flex lg:hidden items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => setMobilePanel('input')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mobilePanel === 'input'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              1. Criação
            </button>
            <button
              type="button"
              onClick={() => setMobilePanel('output')}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                mobilePanel === 'output'
                  ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              2. Resultado
            </button>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div
              role="status"
              aria-live="polite"
              className={`flex items-center gap-2 text-xs sm:text-sm font-medium whitespace-nowrap shrink-0 ${statusIndicator.tone}`}
            >
              {statusIndicator.icon}
              <span className="hidden sm:inline">{statusIndicator.label}</span>
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              aria-label={isDark ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
              title={isDark ? 'Tema claro' : 'Tema escuro'}
              className="w-9 h-9 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white flex items-center justify-center transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600"
            >
              {isDark ? (
                <Sun className="w-4 h-4" aria-hidden="true" />
              ) : (
                <Moon className="w-4 h-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Error Strip */}
      {errorMessage && (
        <motion.div
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.16 }}
          role="alert"
          className="shrink-0 bg-red-50 dark:bg-red-950/50 border-b border-red-200 dark:border-red-900/70 px-4 sm:px-6 py-2.5"
        >
          <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3 text-xs sm:text-sm text-red-800 dark:text-red-200">
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle
                className="w-4 h-4 mt-0.5 text-red-600 dark:text-red-400 shrink-0"
                aria-hidden="true"
              />
              <span className="break-words whitespace-pre-wrap">{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMessage(null)}
              aria-label="Fechar aviso"
              className="p-1 text-red-600 dark:text-red-300 hover:text-red-900 dark:hover:text-white rounded cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </motion.div>
      )}

      {/* Dual-Panel Workspace (Fits Viewport Without Long-Tail Scroll) */}
      <main className="flex-1 min-h-0 max-w-[1440px] w-full mx-auto p-3 sm:p-4 lg:p-5 grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5">
        {/* PAINEL 1: CRIAÇÃO (Texto, Microfone + Revisor, Voz) */}
        <form
          onSubmit={handleGenerateAudioAndSubtitles}
          className={`lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col md:flex-row min-h-[540px] lg:min-h-0 overflow-hidden ${
            mobilePanel === 'input' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Internal Sidebar of Panel 1 */}
          <aside
            aria-label="Navegação do painel de criação"
            className="w-full md:w-48 shrink-0 bg-slate-50/70 dark:bg-slate-900/60 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 p-3 flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <p className="hidden md:block px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                Entrada & Voz
              </p>
              <nav className="flex md:flex-col gap-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setLeftTab('text')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    leftTab === 'text'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <FilePenLine className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Texto</span>
                </button>

                <button
                  type="button"
                  onClick={() => setLeftTab('mic')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    leftTab === 'mic'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <Mic
                    className={`w-4 h-4 shrink-0 ${
                      dictationStatus === 'recording' ? 'text-red-600 dark:text-red-400' : ''
                    }`}
                    aria-hidden="true"
                  />
                  <span>Microfone</span>
                </button>

                <button
                  type="button"
                  onClick={() => setLeftTab('voice')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    leftTab === 'voice'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <Sliders className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Voz e Estilo</span>
                </button>
              </nav>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
              <div className="hidden md:block text-xs text-slate-500 dark:text-slate-400 space-y-0.5 px-1">
                <p className="truncate font-medium text-slate-700 dark:text-slate-200">
                  {voice} · {selectedLangLabel}
                </p>
                <p className="truncate">{selectedStyleLabel}</p>
              </div>

              <button
                type="submit"
                disabled={isProcessing || isDictatingOrReviewing || text.trim().length === 0}
                className="w-full h-10 px-3 bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:pointer-events-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 whitespace-nowrap cursor-pointer"
              >
                {isProcessing ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                    <span>Processando...</span>
                  </>
                ) : (
                  <>
                    <Volume2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>GERAR ÁUDIO</span>
                  </>
                )}
              </button>
            </div>
          </aside>

          {/* Main Content Area of Panel 1 */}
          <div className="flex-1 min-w-0 min-h-0 p-4 sm:p-5 flex flex-col overflow-y-auto">
            {leftTab === 'text' && (
              <div className="flex-1 flex flex-col min-h-0">
                <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                  <label
                    htmlFor="narration-text"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100"
                  >
                    Texto para Narração
                  </label>

                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => {
                        setLeftTab('mic');
                        if (dictationStatus === 'idle' || dictationStatus === 'reviewed') {
                          void handleToggleMicrophone();
                        }
                      }}
                      disabled={isProcessing || dictationStatus === 'reviewing'}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 hover:text-slate-900 dark:hover:text-white disabled:opacity-50 whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Mic
                        className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400"
                        aria-hidden="true"
                      />
                      <span>Narrar</span>
                    </button>

                    <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {text.length} / {MAX_TEXT_LENGTH}
                    </span>
                  </div>
                </div>

                <textarea
                  id="narration-text"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value);
                    if (dictationStatus === 'reviewed') {
                      setDictationStatus('idle');
                    }
                  }}
                  maxLength={MAX_TEXT_LENGTH}
                  disabled={isProcessing || isDictatingOrReviewing}
                  placeholder="Escreva ou cole aqui o texto para narração, ou use a aba Microfone para ditar com revisão automática..."
                  className="w-full flex-1 min-h-[240px] p-3.5 text-sm sm:text-[15px] leading-relaxed text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 rounded-lg resize-none focus:outline-none focus:bg-white dark:focus:bg-slate-950 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60 transition-colors"
                />

                {dictationStatus === 'reviewed' && (
                  <p className="mt-2.5 text-xs text-emerald-700 dark:text-emerald-400 font-medium flex items-center gap-1.5 shrink-0">
                    <CheckCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    Texto revisado pelo modelo revisor (palavras preservadas).
                  </p>
                )}
              </div>
            )}

            {leftTab === 'mic' && (
              <div className="flex-1 flex flex-col min-h-0 space-y-4">
                <div className="pb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Ditado por Microfone e Revisão Obrigatória
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Sua fala é transcrita e estruturada pelo modelo revisor sem alterar suas palavras antes de gerar áudio.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 py-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleToggleMicrophone}
                    disabled={isProcessing || dictationStatus === 'reviewing'}
                    className={`h-10 px-4 text-xs sm:text-sm font-semibold rounded-lg inline-flex items-center gap-2 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50 disabled:pointer-events-none ${
                      dictationStatus === 'recording'
                        ? 'bg-red-600 hover:bg-red-700 text-white'
                        : 'bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white'
                    }`}
                  >
                    {dictationStatus === 'recording' ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
                        <span className="font-mono tabular-nums">
                          Parar gravação ({Math.floor(recordingSeconds / 60)}:
                          {String(recordingSeconds % 60).padStart(2, '0')})
                        </span>
                      </>
                    ) : dictationStatus === 'reviewing' ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>Transcrevendo e revisando...</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-4 h-4" aria-hidden="true" />
                        <span>Iniciar gravação por voz</span>
                      </>
                    )}
                  </button>

                  {dictationStatus === 'reviewed' && (
                    <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400 flex items-center gap-1.5">
                      <CheckCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                      Revisado e pronto para gerar áudio
                    </span>
                  )}
                </div>

                <div className="flex-1 min-h-0 flex flex-col gap-3">
                  <div className="flex-1 flex flex-col min-h-0">
                    <div className="flex items-center justify-between mb-1.5">
                      <label
                        htmlFor="reviewed-dictation-text"
                        className="text-xs font-medium text-slate-600 dark:text-slate-300"
                      >
                        Texto revisado (enviado para narração)
                      </label>
                      <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500">
                        {text.length} / {MAX_TEXT_LENGTH}
                      </span>
                    </div>
                    <textarea
                      id="reviewed-dictation-text"
                      value={text}
                      onChange={(e) => {
                        setText(e.target.value);
                        if (dictationStatus === 'reviewed') {
                          setDictationStatus('idle');
                        }
                      }}
                      maxLength={MAX_TEXT_LENGTH}
                      disabled={isProcessing || isDictatingOrReviewing}
                      className="w-full flex-1 min-h-[140px] p-3 text-sm leading-relaxed text-slate-900 dark:text-slate-100 bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-700 rounded-lg resize-none focus:outline-none focus:bg-white dark:focus:bg-slate-950 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60"
                    />
                  </div>

                  {rawDictationText && (
                    <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 shrink-0">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Fala original reconhecida:
                      </span>{' '}
                      {rawDictationText}
                    </div>
                  )}
                </div>
              </div>
            )}

            {leftTab === 'voice' && (
              <div className="space-y-4">
                <div className="pb-3 border-b border-slate-100 dark:border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Configurações de Voz (Gemini TTS)
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Escolha o idioma, a voz e o estilo da narração gerada.
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="select-language"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                  >
                    Idioma
                  </label>
                  <select
                    id="select-language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    disabled={isProcessing || isDictatingOrReviewing}
                    className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60"
                  >
                    {SUPPORTED_LANGUAGES.map((lang) => (
                      <option key={lang.code} value={lang.code}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="select-voice"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                  >
                    Voz
                  </label>
                  <select
                    id="select-voice"
                    value={voice}
                    onChange={(e) => setVoice(e.target.value)}
                    disabled={isProcessing}
                    className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60"
                  >
                    {GEMINI_TTS_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} — {v.description}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="select-style"
                    className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                  >
                    Estilo de Narração
                  </label>
                  <select
                    id="select-style"
                    value={stylePreset}
                    onChange={(e) => setStylePreset(e.target.value)}
                    disabled={isProcessing}
                    className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60"
                  >
                    {NARRATION_STYLES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>

                {stylePreset === 'custom' && (
                  <div>
                    <label
                      htmlFor="custom-style"
                      className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1.5"
                    >
                      Descreva o estilo desejado
                    </label>
                    <input
                      id="custom-style"
                      type="text"
                      value={customStyle}
                      onChange={(e) => setCustomStyle(e.target.value)}
                      disabled={isProcessing}
                      placeholder="Ex: Tom cinematográfico pausado e inspirador"
                      className="w-full h-10 px-3 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-lg focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 disabled:opacity-60"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </form>

        {/* PAINEL 2: RESULTADO (Reprodutor, Transcrição Palavra por Palavra, SRT, Exportação) */}
        <section
          aria-label="Painel de áudio, transcrição e exportação"
          className={`lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col md:flex-row min-h-[540px] lg:min-h-0 overflow-hidden ${
            mobilePanel === 'output' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Internal Sidebar of Panel 2 */}
          <aside
            aria-label="Navegação do painel de resultado"
            className="w-full md:w-48 shrink-0 bg-slate-50/70 dark:bg-slate-900/60 border-b md:border-b-0 md:border-r border-slate-200 dark:border-slate-800 p-3 flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <p className="hidden md:block px-2 text-xs font-semibold text-slate-500 dark:text-slate-400">
                Áudio & Legendas
              </p>
              <nav className="flex md:flex-col gap-1 overflow-x-auto">
                <button
                  type="button"
                  onClick={() => setRightTab('words')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    rightTab === 'words'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <AlignLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Palavras</span>
                </button>

                <button
                  type="button"
                  onClick={() => setRightTab('text')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    rightTab === 'text'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Texto</span>
                </button>

                <button
                  type="button"
                  onClick={() => setRightTab('srt')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    rightTab === 'srt'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <Captions className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Legendas (.srt)</span>
                </button>

                <button
                  type="button"
                  onClick={() => setRightTab('progress')}
                  className={`flex items-center gap-2.5 px-2.5 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    rightTab === 'progress'
                      ? 'bg-white dark:bg-slate-800 text-indigo-700 dark:text-indigo-400 border border-slate-200 dark:border-slate-700 shadow-2xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100/70 dark:hover:bg-slate-800/60 border border-transparent'
                  }`}
                >
                  <ListChecks className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Progresso</span>
                </button>
              </nav>
            </div>

            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              {canExport && (
                <p
                  title={`${projectTitle}.zip`}
                  className="hidden md:block text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate px-1"
                >
                  {projectTitle}.zip
                </p>
              )}

              <button
                type="button"
                onClick={handleDownloadZip}
                disabled={!canExport || isExportingZip}
                className="w-full h-10 px-3 bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600 text-white text-xs font-semibold rounded-lg inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap cursor-pointer"
              >
                {isExportingZip ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
                    <span>Empacotando...</span>
                  </>
                ) : (
                  <>
                    <FileArchive className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>BAIXAR PROJETO</span>
                  </>
                )}
              </button>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={handleDownloadAudio}
                  disabled={!audioBlob || isProcessing}
                  className="h-9 px-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 inline-flex items-center justify-center gap-1 disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap cursor-pointer"
                >
                  <Download className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>Áudio</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadSrt}
                  disabled={!srtContent || isProcessing}
                  className="h-9 px-2 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 inline-flex items-center justify-center gap-1 disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap cursor-pointer"
                >
                  <FileText className="w-3 h-3 shrink-0" aria-hidden="true" />
                  <span>SRT</span>
                </button>
              </div>
            </div>
          </aside>

          {/* Main Content Area of Panel 2 */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
            {/* Pinned Slim Audio Player */}
            <AudioPlayer
              key={audioUrl || 'empty'}
              audioUrl={audioUrl}
              durationHint={audioDuration}
              sizeBytes={audioSizeBytes}
              onDownloadAudio={handleDownloadAudio}
              disabled={isProcessing}
              embedded
            />

            {/* Scrollable Body of Panel 2 */}
            <div className="flex-1 min-h-0 p-4 sm:p-5 flex flex-col overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                <div className="flex items-baseline gap-2.5 min-w-0">
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                    {rightTab === 'words'
                      ? 'Transcrição Palavra por Palavra'
                      : rightTab === 'text'
                        ? 'Texto Reconhecido (Groq)'
                        : rightTab === 'srt'
                          ? 'Legendas (legendas.srt)'
                          : 'Etapas do Processamento'}
                  </h2>
                  {transcription && rightTab !== 'progress' && (
                    <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 truncate">
                      {transcription.words.length} palavras · {transcription.segments.length}{' '}
                      segmentos
                    </span>
                  )}
                </div>

                {audioBlob && (
                  <button
                    type="button"
                    onClick={handleRetryTranscription}
                    disabled={isProcessing}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 disabled:opacity-45 disabled:pointer-events-none transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3 h-3 ${step === 'transcribing' ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    Transcrever novamente
                  </button>
                )}
              </div>

              {rightTab === 'progress' ? (
                <div className="flex-1 overflow-y-auto pr-1 space-y-4">
                  <ol className="space-y-2.5">
                    {stepOrder.map((item) => (
                      <li key={item.key} className="flex items-center gap-3 text-sm">
                        <span
                          className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                            item.done
                              ? 'bg-emerald-50 dark:bg-emerald-950/60 border-emerald-200 dark:border-emerald-800 text-emerald-600 dark:text-emerald-400'
                              : item.active
                                ? 'bg-indigo-50 dark:bg-indigo-950/60 border-indigo-200 dark:border-indigo-800 text-indigo-600 dark:text-indigo-400'
                                : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-400 dark:text-slate-500'
                          }`}
                        >
                          {item.done ? (
                            <Check className="w-3 h-3" aria-hidden="true" />
                          ) : item.active ? (
                            <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                          ) : (
                            <span className="w-1.5 h-1.5 rounded-full bg-slate-300 dark:bg-slate-600" />
                          )}
                        </span>
                        <span
                          className={
                            item.done
                              ? 'text-slate-900 dark:text-slate-100 font-medium'
                              : item.active
                                ? 'text-indigo-700 dark:text-indigo-400 font-medium'
                                : 'text-slate-500 dark:text-slate-400'
                          }
                        >
                          {item.label}
                        </span>
                      </li>
                    ))}
                  </ol>

                  <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
                    <label
                      htmlFor="zip-project-title"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-300"
                    >
                      Título contextual do pacote ZIP
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        id="zip-project-title"
                        type="text"
                        value={projectTitle}
                        onChange={(e) => setProjectTitle(e.target.value)}
                        maxLength={60}
                        className="flex-1 h-9 px-2.5 text-xs font-mono text-slate-900 dark:text-slate-100 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-700 rounded-md focus:outline-none focus:bg-white dark:focus:bg-slate-950 focus:border-indigo-500"
                      />
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400 shrink-0">
                        .zip
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      O arquivo contém exclusivamente{' '}
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        audio.wav
                      </span>{' '}
                      e{' '}
                      <span className="font-mono text-slate-700 dark:text-slate-300">
                        legendas.srt
                      </span>
                      .
                    </p>
                  </div>
                </div>
              ) : step === 'transcribing' || step === 'creating_subtitles' ? (
                <div className="flex-1 flex flex-col items-center justify-center text-center gap-2">
                  <Loader2
                    className="w-6 h-6 animate-spin text-indigo-600 dark:text-indigo-400"
                    aria-hidden="true"
                  />
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                    {statusIndicator.label}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 max-w-xs">
                    A Groq está extraindo os timestamps individuais de cada palavra pronunciada.
                  </p>
                </div>
              ) : transcription ? (
                rightTab === 'words' ? (
                  <div className="flex-1 overflow-y-auto pr-1 space-y-0.5">
                    {transcription.words.length > 0 ? (
                      transcription.words.map((w, idx) => (
                        <div
                          key={`${idx}-${w.start}-${w.word}`}
                          className="flex items-baseline gap-4 text-sm py-1.5 px-2 rounded-md hover:bg-slate-50 dark:hover:bg-slate-800/60 border-b border-slate-100 dark:border-slate-800/80 last:border-b-0"
                        >
                          <span className="text-xs font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                            {formatWordTime(w.start)}
                          </span>
                          <span className="text-slate-900 dark:text-slate-100 font-medium">
                            {w.word}
                          </span>
                        </div>
                      ))
                    ) : (
                      <p className="text-sm text-slate-500 dark:text-slate-400 py-4">
                        Nenhuma palavra com timestamp retornada.
                      </p>
                    )}
                  </div>
                ) : rightTab === 'text' ? (
                  <div className="flex-1 overflow-y-auto pr-1 space-y-4">
                    <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                      {transcription.text || 'Nenhum texto reconhecido.'}
                    </p>

                    {transcription.segments.length > 0 && (
                      <div className="border-t border-slate-100 dark:border-slate-800 pt-3 space-y-1.5">
                        {transcription.segments.map((seg) => (
                          <div
                            key={seg.id}
                            className="flex items-baseline gap-3 text-xs py-1.5 border-b border-slate-50 dark:border-slate-800/70 last:border-b-0"
                          >
                            <span className="font-mono tabular-nums text-slate-400 dark:text-slate-500 shrink-0">
                              {formatSegmentTime(seg.start)} → {formatSegmentTime(seg.end)}
                            </span>
                            <span className="text-slate-700 dark:text-slate-300 leading-relaxed">
                              {seg.text}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex-1 min-h-0 flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        Granularidade SRT:
                      </span>
                      <div className="inline-flex items-center gap-1 p-0.5 bg-slate-100 dark:bg-slate-800 rounded-md">
                        <button
                          type="button"
                          onClick={() => setSrtMode('word')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                            srtMode === 'word'
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          Palavra por palavra
                        </button>
                        <button
                          type="button"
                          onClick={() => setSrtMode('segment')}
                          className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                            srtMode === 'segment'
                              ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs'
                              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                          }`}
                        >
                          Por frases
                        </button>
                      </div>
                    </div>

                    <pre className="flex-1 min-h-0 p-3 bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg text-xs font-mono leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap overflow-y-auto">
                      {srtContent || 'Nenhuma legenda gerada.'}
                    </pre>
                  </div>
                )
              ) : step === 'error' && errorMessage ? (
                <div className="flex-1 flex flex-col items-center justify-center px-4 py-6">
                  <div className="w-full max-w-md rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-4 sm:p-5 space-y-3 text-left">
                    <div className="flex items-start gap-2.5">
                      <AlertCircle
                        className="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-1">
                        <h3 className="text-sm font-semibold text-red-900 dark:text-red-200">
                          {audioBlob
                            ? 'Falha na transcrição com a Groq'
                            : 'Erro no processamento'}
                        </h3>
                        <p className="text-xs sm:text-sm text-red-800 dark:text-red-300 break-words whitespace-pre-wrap leading-relaxed">
                          {errorMessage}
                        </p>
                      </div>
                    </div>

                    {audioBlob && (
                      <div className="pt-2 border-t border-red-200/70 dark:border-red-900/50 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-red-700 dark:text-red-300">
                          O áudio WAV foi gerado e pode ser ouvido ou baixado acima.
                        </span>
                        <button
                          type="button"
                          onClick={handleRetryTranscription}
                          disabled={isProcessing}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-50"
                        >
                          <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Tentar transcrever novamente</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center text-center text-sm text-slate-500 dark:text-slate-400 px-4">
                  Gere um áudio para visualizar a transcrição palavra por palavra e baixar o pacote ZIP.
                </div>
              )}
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
