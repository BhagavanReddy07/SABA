'use client';

import Link from 'next/link';
import { RefreshCcw, Sparkles } from 'lucide-react';

export default function ErrorPage({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden px-4">
      <div className="aurora" />
      <div className="animate-fade-up glass-deep relative z-10 w-full max-w-md rounded-3xl p-8 text-center">
        <Link href="/" className="mb-6 flex items-center justify-center gap-2 font-display text-2xl font-bold">
          <Sparkles className="h-6 w-6 text-violet-400" />
          <span className="text-gradient">SABA</span>
        </Link>
        <h1 className="font-display text-lg font-semibold text-slate-100">Something went wrong</h1>
        <p className="mb-6 mt-1 text-xs text-slate-500">That page hit an unexpected error.</p>
        <div className="flex justify-center gap-3">
          <button onClick={reset} className="btn-primary">
            <RefreshCcw className="h-4 w-4" /> Try again
          </button>
          <Link href="/chat" className="btn-ghost">
            Back to chat
          </Link>
        </div>
      </div>
    </div>
  );
}
