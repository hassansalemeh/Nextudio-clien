import { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import styles from '../Books.module.css'

export type SignaturePadHandle = {
  clear: () => void
  // puts a picture of a signature on the pad (fitted in the middle, its white paper made see-through)
  draw: (url: string) => Promise<void>
  // the signature as a PNG data URL, or null while the pad is empty
  dataUrl: () => string | null
}

type Props = {
  label: string
  // the drawn signature as a PNG data URL, or null while the pad is empty
  onChange: (dataUrl: string | null) => void
}

const WIDTH = 700
const HEIGHT = 220

// A place to sign with a finger, a pen or the mouse. The drawing is handed up as a PNG each time a stroke ends,
// a picture is put on it, or it is cleared.
const SignaturePad = forwardRef<SignaturePadHandle, Props>(function SignaturePad({ label, onChange }, ref) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  }, [onChange])

  function read() {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return null
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    for (let i = 3; i < pixels.length; i += 16) if (pixels[i]) return canvas.toDataURL('image/png')
    return null
  }

  useEffect(() => {
    const canvas = canvasRef.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    context.lineCap = 'round'
    context.lineJoin = 'round'
    context.strokeStyle = '#111'
    let drawing = false
    let last: [number, number] | null = null
    const point = (event: PointerEvent): [number, number, number] => {
      const box = canvas.getBoundingClientRect()
      return [((event.clientX - box.left) * canvas.width) / box.width, ((event.clientY - box.top) * canvas.height) / box.height, event.pressure || 0.5]
    }
    const down = (event: PointerEvent) => {
      drawing = true
      const [x, y] = point(event)
      last = [x, y]
      canvas.setPointerCapture?.(event.pointerId)
      event.preventDefault()
    }
    const move = (event: PointerEvent) => {
      if (!drawing || !last) return
      const [x, y, pressure] = point(event)
      context.lineWidth = 1.6 + pressure * 2.4
      context.beginPath()
      context.moveTo(last[0], last[1])
      context.lineTo(x, y)
      context.stroke()
      last = [x, y]
      event.preventDefault()
    }
    const up = () => {
      if (!drawing) return
      drawing = false
      last = null
      onChangeRef.current(read())
    }
    canvas.addEventListener('pointerdown', down)
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
    canvas.addEventListener('pointerleave', up)
    canvas.addEventListener('pointercancel', up)
    return () => {
      canvas.removeEventListener('pointerdown', down)
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      canvas.removeEventListener('pointerleave', up)
      canvas.removeEventListener('pointercancel', up)
    }
  }, [])

  useImperativeHandle(ref, () => ({
    clear() {
      const canvas = canvasRef.current
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height)
      onChangeRef.current(null)
    },
    draw(url: string) {
      return new Promise<void>((resolve) => {
        const canvas = canvasRef.current
        const context = canvas?.getContext('2d')
        if (!canvas || !context || !url) return resolve()
        const image = new Image()
        image.onload = () => {
          context.clearRect(0, 0, canvas.width, canvas.height)
          const scale = Math.min((canvas.width * 0.9) / image.width, (canvas.height * 0.9) / image.height)
          const width = image.width * scale
          const height = image.height * scale
          context.drawImage(image, (canvas.width - width) / 2, (canvas.height - height) / 2, width, height)
          try {
            // the white of a photographed or scanned signature is made see-through
            const data = context.getImageData(0, 0, canvas.width, canvas.height)
            const pixels = data.data
            for (let i = 0; i < pixels.length; i += 4) if ((pixels[i] + pixels[i + 1] + pixels[i + 2]) / 3 > 200) pixels[i + 3] = 0
            context.putImageData(data, 0, 0)
          } catch {
            // a picture the browser will not let us read stays as it is
          }
          onChangeRef.current(read())
          resolve()
        }
        image.onerror = () => resolve()
        image.src = url
      })
    },
    dataUrl: read,
  }))

  return <canvas ref={canvasRef} className={styles.pad} width={WIDTH} height={HEIGHT} aria-label={label} />
})

export default SignaturePad
