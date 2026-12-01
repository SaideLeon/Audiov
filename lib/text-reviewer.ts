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
  const langLabel = langInfo ? langInfo.promptName : 'Portuguese';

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
