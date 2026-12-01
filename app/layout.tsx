import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'AI Audio Studio — Narração Gemini TTS & Legendas Groq',
  description:
    'Transforme textos em narrações de estúdio com Google Gemini TTS e gere legendas sincronizadas (SRT) automaticamente com Groq Whisper.',
  openGraph: {
    title: 'AI Audio Studio — Narração Gemini TTS & Legendas Groq',
    description:
      'Transforme textos em narrações de estúdio com Google Gemini TTS e gere legendas sincronizadas (SRT) automaticamente com Groq Whisper.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'AI Audio Studio — Narração Gemini TTS & Legendas Groq',
    description:
      'Transforme textos em narrações de estúdio com Google Gemini TTS e gere legendas sincronizadas (SRT) automaticamente com Groq Whisper.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt">
      <body suppressHydrationWarning className="min-h-screen bg-slate-50 text-slate-900">
        {children}
      </body>
    </html>
  );
}
