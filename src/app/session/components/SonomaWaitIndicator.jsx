import styles from './SonomaWaitIndicator.module.css';

export default function SonomaWaitIndicator({ label, reason, overlay = false }) {
  if (!label) return null;
  return (
    <div className={overlay ? styles.overlay : styles.inline} data-sonoma-loading={reason || 'lesson'}>
      <div className={styles.badge} role="status" aria-live="polite" aria-atomic="true">
        <div className={'ms-spinner-legacy ' + styles.rings} aria-hidden="true">
          <div className={'ms-spinner ' + styles.core} />
        </div>
        <span>{label}</span>
      </div>
    </div>
  );
}
