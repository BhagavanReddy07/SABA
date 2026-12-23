import Link from 'next/link';
import { Sparkles } from 'lucide-react';

export default function NotFound() {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      <div className="aurora" />
      <div className="animate-fade-up glass-deep relative z-10 w-full max-w-md rounded-3xl p-8 text-center">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2 font-display text-2xl font-bold">
          <Sparkles className="h-6 w-6 text-violet-400" />
          <span className="text-gradient">SABA</span>
        </Link>
        <h1 className="font-display text-lg font-semibold text-slate-100">Page not found</h1>
        <p className="mb-6 mt-1 text-xs text-slate-500">The page you’re looking for doesn’t exist or is no longer shared.</p>
        <Link href="/" className="btn-primary">
          Go home
        </Link>
      </div>
    </div>
  );
}
