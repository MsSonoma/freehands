export default function LoadingLessonRoute() {
  return (
    <main aria-busy="true" style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', background: '#101827', color: '#fff' }}>
      <p role="status">Opening lesson...</p>
    </main>
  )
}
