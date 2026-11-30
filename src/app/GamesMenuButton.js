'use client';

import { useRouter } from 'next/navigation';

export default function GamesMenuButton({ className }) {
  const router = useRouter();

  return (
    <button
      type="button"
      className={className}
      onClick={() => router.push('/play')}
      aria-label="Open games menu"
      title="Open games menu"
    >
      Games
    </button>
  );
}
