import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { MAX_TEXT_LENGTH, SUPPORTED_LANGUAGES } from './tts-options';

const REVIEWER_MODEL = 'gemini-3.1-flash-lite';

function getReviewerClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey) {
    throw new Error(
      'Chave da API do Google Gemini não configurada no servidor (GEMINI_API_KEY / GOOGLE_API_KEY).'
    );
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export async function reviewDictatedText(
  rawText: string,
  languageCode: string
): Promise<string> {
  const cleaned = rawText.trim();
  if (!cleaned) {
    throw new Error('Nenhuma fala foi reconhecida na gravação.');
  }

  const langInfo = SUPPORTED_LANGUAGES.find((l) => l.code === languageCode);
  const langLabel = langInfo ? langInfo.promptName : 'Brazilian Portuguese';

  const ai = getReviewerClient();

  const systemInstruction = [
    `You are a strict text editor and proofreader for ${langLabel} narration scripts.`,
    'Your job is to review, structure, punctuate, and improve the readability and formatting of the user’s dictated speech WITHOUT changing their words.',
    'STRICT RULES:',
    '1. DO NOT replace, substitute, paraphrase, summarize, remove, or add new content words.',
    '2. Keep the user’s exact words in the exact order they were spoken.',
    '3. Only add/fix punctuation (periods, commas, question marks, exclamation marks), capitalization, spelling/accents of the spoken words, and clear paragraph/sentence breaks so the script flows cleanly when narrated.',
    '4. Return ONLY the revised text itself, with no explanations, prefixes, quotes, or commentary.',
  ].join(' ');

  const response = await ai.models.generateContent({
    model: REVIEWER_MODEL,
    contents: cleaned,
    config: {
      systemInstruction,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.MINIMAL,
      },
    },
  });

  const reviewed = (response.text ?? '').trim();
  if (!reviewed) {
    return cleaned.slice(0, MAX_TEXT_LENGTH);
  }

  return reviewed.slice(0, MAX_TEXT_LENGTH);
}

export function sanitizeProjectTitle(rawTitle: string): string {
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

function buildFallbackTitle(text: string): string {
  const words = text
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 2)
    .slice(0, 4);
  return sanitizeProjectTitle(words.join('_'));
}

export async function generateProjectTitle(
  text: string,
  languageCode: string
): Promise<string> {
  const cleaned = text.trim();
  if (!cleaned) {
    return 'Meu_Projeto';
  }

  const langInfo = SUPPORTED_LANGUAGES.find((l) => l.code === languageCode);
  const langLabel = langInfo ? langInfo.promptName : 'Brazilian Portuguese';

  try {
    const ai = getReviewerClient();
    const response = await ai.models.generateContent({
      model: REVIEWER_MODEL,
      contents: cleaned.slice(0, 1500),
      config: {
        systemInstruction: [
          `Analyze the context and central subject of this ${langLabel} narration script and generate a concise, descriptive file title in ${langLabel}.`,
          'Rules:',
          '1. Use 2 to 5 words maximum.',
          '2. Return ONLY the title words, with no quotes, no file extension, no punctuation, and no explanations.',
          '3. Capture the core theme of the text cleanly.',
        ].join(' '),
        thinkingConfig: {
          thinkingLevel: ThinkingLevel.MINIMAL,
        },
      },
    });

    const candidate = (response.text ?? '').trim();
    if (!candidate) {
      return buildFallbackTitle(cleaned);
    }
    return sanitizeProjectTitle(candidate);
  } catch {
    return buildFallbackTitle(cleaned);
  }
}

