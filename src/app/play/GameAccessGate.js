'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { requestFacilitatorPinException } from '@/app/lib/pinGate';

const GAMES_ACCESS_KEY = 'ms_sonoma_games_access';

export default function GameAccessGate({ children }) {
  const router = useRouter();
  const [authorized, setAuthorized] = useState(false);

  useEffect(() => {
    let active = true;

    async function authorize() {
      try {
        if (window.sessionStorage.getItem(GAMES_ACCESS_KEY) === '1') {
          if (active) setAuthorized(true);
          return;
        }
      } catch {}

      const pin = await requestFacilitatorPinException({
        title: 'Games access',
        message: 'Enter the Facilitator PIN to open the games menu.',
      });

      if (!active) return;
      if (!pin) {
        router.replace('/');
        return;
      }

      try {
        window.sessionStorage.setItem(GAMES_ACCESS_KEY, '1');
      } catch {}
      setAuthorized(true);
    }

    authorize();
    return () => { active = false; };
  }, [router]);

  if (!authorized) {
    return (
      <main
        aria-live="polite"
        style={{ minHeight: '40vh', display: 'grid', placeItems: 'center', padding: 24, color: '#77736b', fontSize: 14 }}
      >
        Checking access...
      </main>
    );
  }

  return children;
}
