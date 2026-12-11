'use client'

import { Component, lazy, Suspense, useEffect, useState } from 'react'

const pendingStyle = {
  position: 'fixed', bottom: 16, right: 16, zIndex: 10000,
  display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 12,
  maxWidth: 'min(360px, calc(100vw - 32px))',
  background: '#fff', color: '#1f2937', padding: 12,
  border: '1px solid #cbd5e1', borderRadius: 10, boxShadow: '0 8px 28px #0003',
}

function PendingTool({ label, onClose, failed = false }) {
  return <div style={pendingStyle}>
    <span role={failed ? 'alert' : 'status'}>{failed ? 'Could not load ' + label + '. Reload to try again.' : 'Opening ' + label + '...'}</span>
    {onClose && <button type="button" onClick={onClose}>Cancel</button>}
  </div>
}

class ToolBoundary extends Component {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? this.props.failure : this.props.children
  }
}

export function deferFacilitatorTool(load, label, visibilityProp) {
  const Tool = lazy(load)
  return function DeferredFacilitatorTool(props) {
    const open = visibilityProp ? Boolean(props[visibilityProp]) : true
    const [opened, setOpened] = useState(false)
    useEffect(() => { if (open) setOpened(true) }, [open])
    // Two overlays were always mounted before this split. Retain their existing
    // state across close/reopen after the first open, but don't load them earlier.
    if (!open && !opened) return null
    return <ToolBoundary failure={open ? <PendingTool failed label={label} onClose={props.onClose} /> : null}>
      <Suspense fallback={open ? <PendingTool label={label} onClose={props.onClose} /> : null}>
        <Tool {...props} />
      </Suspense>
    </ToolBoundary>
  }
}
