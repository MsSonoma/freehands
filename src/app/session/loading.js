import SonomaWaitIndicator from './components/SonomaWaitIndicator';

export default function LoadingLessonRoute() {
  return (
    <main aria-busy="true" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', background: '#101827', color: '#fff' }}>
      <SonomaWaitIndicator label="Opening lesson..." reason="navigation" />
    </main>
  )
}
