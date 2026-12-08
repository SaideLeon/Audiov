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

const themeInitScript = `
(function() {
  try {
    var stored = localStorage.getItem('ai-audio-studio-theme');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var isDark = stored ? stored === 'dark' : prefersDark;
    if (isDark) {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  } catch (e) {}
})();
`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="pt" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
      </head>
      <body
        suppressHydrationWarning
        className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 transition-colors"
      >
        {children}
      </body>
    </html>
  );
}
