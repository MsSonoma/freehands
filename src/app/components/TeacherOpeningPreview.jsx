export default function TeacherOpeningPreview({ text, onSkip }) {
  return (
    <section aria-label="Lesson preview" style={{ width: 'min(calc(100% - 32px), 480px)', boxSizing: 'border-box',
      padding: 20, borderRadius: 12, background: '#fff', color: '#172033', boxShadow: '0 2px 12px #0002' }}>
      <p role="status" style={{ margin: '0 0 8px', fontSize: 13 }}>Up next</p>
      <p style={{ margin: '0 0 12px', lineHeight: 1.5, overflowWrap: 'anywhere' }}>{text}</p>
      <button type="button" onClick={onSkip} style={{ minHeight: 44, padding: '0 12px', borderRadius: 8,
        border: '1px solid #46546a', background: '#fff', color: '#172033', font: 'inherit', cursor: 'pointer' }}>
        Skip hello
      </button>
    </section>
  )
}
