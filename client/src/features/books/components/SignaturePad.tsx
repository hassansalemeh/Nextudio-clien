import { useEffect, useRef } from 'react'
import SignaturePadLibrary from 'signature_pad'
import styles from '../Books.module.css'

type Props = {
  label: string
  // the drawn signature as a PNG data URL, or null while the pad is empty
  onChange: (dataUrl: string | null) => void
}

// A place to sign with a finger, a pen or the mouse. The drawing is handed up as a PNG each time a stroke ends.
function SignaturePad({ label, onChange }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const padRef = useRef<SignaturePadLibrary | null>(null)
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    // draw at the screen's own sharpness, or the line looks blurred on a phone
    const ratio = Math.max(window.devicePixelRatio || 1, 1)
    canvas.width = canvas.offsetWidth * ratio
    canvas.height = canvas.offsetHeight * ratio
    canvas.getContext('2d')?.scale(ratio, ratio)
    const pad = new SignaturePadLibrary(canvas, { penColor: '#1b1b1b' })
    const report = () => onChangeRef.current(pad.isEmpty() ? null : pad.toDataURL('image/png'))
    pad.addEventListener('endStroke', report)
    padRef.current = pad
    return () => {
      pad.removeEventListener('endStroke', report)
      pad.off()
    }
  }, [])

  function clear() {
    padRef.current?.clear()
    onChange(null)
  }

  return (
    <div>
      <canvas ref={canvasRef} className={styles.pad} aria-label={label} />
      <div className={styles.padRow}>
        <span>{label}</span>
        <button type="button" className="btn-sm btn-ghost" onClick={clear}>Clear</button>
      </div>
    </div>
  )
}

export default SignaturePad
