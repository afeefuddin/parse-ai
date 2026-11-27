import type { Metadata } from 'next';
import Link from 'next/link';
import { IBM_Plex_Mono, Public_Sans } from 'next/font/google';
import { Providers } from './providers';
import './globals.css';

const publicSans = Public_Sans({ subsets: ['latin'], variable: '--font-public-sans', display: 'swap' });
const plexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-plex-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: { default: 'Documents · parse.ai', template: '%s · parse.ai' },
  description: 'Review values extracted from PDFs against their source text.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${publicSans.variable} ${plexMono.variable}`}>
      <body className="min-h-dvh">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-sheet focus:px-3 focus:py-2"
        >
          Skip to content
        </a>
        <Providers>
          <header className="border-b border-rule bg-sheet">
            <div className="mx-auto flex h-12 max-w-[96rem] items-center gap-6 px-4 sm:px-6">
              <Link href="/" className="text-[15px] font-semibold tracking-tight">
                parse.ai
              </Link>
              <nav aria-label="Primary">
                <Link href="/" className="text-sm text-graphite hover:text-ink">
                  Documents
                </Link>
              </nav>
            </div>
          </header>
          <main id="main" className="mx-auto max-w-[96rem] px-4 pt-6 pb-16 sm:px-6 sm:pt-8">
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
