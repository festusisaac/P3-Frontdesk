import type { Metadata, Viewport } from 'next';
import { Inter, Oswald } from 'next/font/google';
import type { ReactNode } from 'react';
import { Providers } from './providers';
import './globals.css';

const inter = Inter({ subsets: ['latin'], variable: '--font-inter', display: 'swap' });
const oswald = Oswald({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-oswald', display: 'swap' });

export const metadata: Metadata = {
  title: { default: 'P3 FrontDesk', template: '%s · P3 FrontDesk' },
  description: 'Your front desk on WhatsApp, open 24/7: bookings, chats and walk-in queues.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#0D0D0D' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB" className={`${inter.variable} ${oswald.variable}`}>
      <body className="min-h-dvh bg-page text-ink antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
