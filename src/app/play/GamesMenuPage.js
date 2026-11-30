'use client';

import { useRouter } from 'next/navigation';
import GamesOverlay from '@/app/session/components/games/GamesOverlay';

export default function GamesMenuPage() {
  const router = useRouter();

  return <GamesOverlay onClose={() => router.replace('/')} />;
}
