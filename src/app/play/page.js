import GameAccessGate from './GameAccessGate';
import GamesMenuPage from './GamesMenuPage';

export const metadata = {
  title: 'Games',
  description: 'Choose a game from the Ms. Sonoma play collection.',
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default function GameLibraryPage() {
  return (
    <GameAccessGate>
      <GamesMenuPage />
    </GameAccessGate>
  );
}
