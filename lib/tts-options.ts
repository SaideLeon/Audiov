export interface LanguageOption {
  code: string;
  label: string;
  promptName: string;
  ttsLanguageCode?: string;
}

export interface VoiceOption {
  id: string;
  label: string;
  description: string;
}

export interface StyleOption {
  id: string;
  label: string;
  instruction: string;
}

export const SUPPORTED_LANGUAGES: LanguageOption[] = [
  {
    code: 'pt',
    label: 'Português (Brasil)',
    promptName: 'Brazilian Portuguese',
    ttsLanguageCode: 'pt-BR',
  },
  { code: 'en', label: 'Inglês (English)', promptName: 'English' },
  { code: 'es', label: 'Espanhol (Español)', promptName: 'Spanish' },
  { code: 'fr', label: 'Francês (Français)', promptName: 'French' },
  { code: 'de', label: 'Alemão (Deutsch)', promptName: 'German' },
  { code: 'it', label: 'Italiano (Italiano)', promptName: 'Italian' },
  { code: 'ja', label: 'Japonês (日本語)', promptName: 'Japanese' },
  { code: 'ko', label: 'Coreano (한국어)', promptName: 'Korean' },
];

export const GEMINI_TTS_VOICES: VoiceOption[] = [
  { id: 'Kore', label: 'Kore', description: 'Firme e clara' },
  { id: 'Puck', label: 'Puck', description: 'Animada e expressiva' },
  { id: 'Charon', label: 'Charon', description: 'Informativa e profunda' },
  { id: 'Fenrir', label: 'Fenrir', description: 'Dinâmica e intensa' },
  { id: 'Zephyr', label: 'Zephyr', description: 'Brilhante e leve' },
  { id: 'Aoede', label: 'Aoede', description: 'Suave e natural' },
  { id: 'Autonoe', label: 'Autonoe', description: 'Brilhante e acolhedora' },
  { id: 'Achernar', label: 'Achernar', description: 'Macia e serena' },
  { id: 'Achird', label: 'Achird', description: 'Amigável e conversacional' },
  { id: 'Algieba', label: 'Algieba', description: 'Fluida e articulada' },
  { id: 'Alnilam', label: 'Alnilam', description: 'Decidida e corporativa' },
  { id: 'Algenib', label: 'Algenib', description: 'Grave e marcante' },
];

export const NARRATION_STYLES: StyleOption[] = [
  {
    id: 'natural',
    label: 'Padrão (Natural)',
    instruction: 'Clear, natural, balanced studio narration',
  },
  {
    id: 'news',
    label: 'Locutor Profissional',
    instruction: 'Clear, authoritative, professional news anchor',
  },
  {
    id: 'calm',
    label: 'Calmo e Acolhedor',
    instruction: 'Warm, calm, soothing, unhurried storytelling',
  },
  {
    id: 'energetic',
    label: 'Entusiasmado',
    instruction: 'Upbeat, bright, energetic, engaging presenter',
  },
  {
    id: 'documentary',
    label: 'Documentário',
    instruction: 'Measured, cinematic, thoughtful documentary narrator',
  },
  {
    id: 'educational',
    label: 'Didático',
    instruction: 'Articulate, patient, clear educational instructor',
  },
  {
    id: 'custom',
    label: 'Personalizado...',
    instruction: '',
  },
];

export interface TranscriptionWord {
  word: string;
  start: number;
  end: number;
}

export interface TranscriptionSegment {
  id: number;
  start: number;
  end: number;
  text: string;
}

export interface TranscriptionResult {
  text: string;
  language: string;
  duration: number;
  segments: TranscriptionSegment[];
  words: TranscriptionWord[];
}

export const MAX_TEXT_LENGTH = 5000;
