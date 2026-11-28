import type { Metadata } from 'next';
import './styles.css';

export const metadata: Metadata = {
  title: 'Kleva Platform Administration',
  description: 'Internal platform operations for Kleva.',
};

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
