import type { Metadata, Viewport } from 'next';
import { Inter, Fraunces } from 'next/font/google';
import { AuthProvider } from '@/contexts/AuthContext';
import { UIProvider } from '@/components/ui/UIProvider';
import { THEME_INIT } from '@/lib/theme';
import { FONT_INIT } from '@/lib/font-scale';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
// Serif editoriale per i titoli della Rivista e del reader
const fraunces = Fraunces({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-display', display: 'swap' });

export const metadata: Metadata = {
  title: 'Linko – Bookmarks',
  description: 'I tuoi segnalibri organizzati e accessibili ovunque.',
  applicationName: 'Linko',
  appleWebApp: { capable: true, title: 'Linko', statusBarStyle: 'black-translucent' },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: dark)', color: '#0b1020' },
    { media: '(prefers-color-scheme: light)', color: '#eceff6' },
  ],
  colorScheme: 'dark light',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="it" className={`${inter.variable} ${fraunces.variable}`} suppressHydrationWarning>
      <head>
        {/* Tema prima del primo paint: evita il lampo scuro in tema chiaro */}
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT }} />
        {/* Dimensione del testo prima del primo paint: evita il salto di layout */}
        <script dangerouslySetInnerHTML={{ __html: FONT_INIT }} />
      </head>
      <body suppressHydrationWarning>
        <AuthProvider>
          <UIProvider>{children}</UIProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
