import { useCallback, useEffect, useRef, useState } from 'react'
import styles from './map.module.scss'
import { FaPlus, FaUndo } from 'react-icons/fa'
import { PiBoundingBox } from 'react-icons/pi'
import { DRAWING } from '../../components/map/constants'
import type { Point, UseState } from '../../components/map/types'
import { getCrosshairWorldCoords, getWorldCoords } from '../../components/map/utils'
import { useMap, type ExtraDrawFn } from '../../components/map/useMap'
import { drawPreviewSegment } from '../../components/map/drawingFunctions'

// Single source of truth for the page's mode union — map.tsx imports this rather
// than declaring its own copy.
export type MapMode = 'maps' | 'map-edit' | 'boundaries' | 'boundary-info' | 'boundary-edit'

// Browsers fire emulated mouse events right after a tap. Mouse input arriving within
// this window after a touch is ignored, so a tap doesn't also count as a click.
const TOUCH_MOUSE_GUARD_MS = 800

interface MapCanvasProps {
    mapId: string   // required, no `?` — this component simply doesn't exist without a map
    runId?: string  // genuinely optional: a map can be viewed with no run overlay
    mode: MapMode
    extraDraw?: ExtraDrawFn
    redrawKey?: unknown
    currentLinePoints: Point[]
    setCurrentLinePoints: UseState<Point[]>
    closedAsPolygon: boolean
    setClosedAsPolygon: UseState<boolean>
    setDrawerOpen: (open: boolean) => void
}

// Owns everything that genuinely can't exist without a selected map: the hook, the
// canvas element + its pan/zoom handlers, and the boundary-drawing action buttons
// (they all need canvasRef/zoom/offset to translate screen taps into map coords).
//
// Two ways to draw a boundary:
// - touch: pan the map under the centre crosshair, tap (or press "+") to add a point
// - mouse: click on the map to add a point at the cursor, click the first point to
//   close a zone; Backspace / Ctrl+Z undo, Enter finishes drawing
export default function MapCanvas({
    mapId,
    runId,
    mode,
    extraDraw,
    redrawKey,
    currentLinePoints,
    setCurrentLinePoints,
    closedAsPolygon,
    setClosedAsPolygon,
    setDrawerOpen
}: MapCanvasProps) {
    // TODO: decide on how exactly i want this to work, for now just show the button if there is at least 3 points.
    const [showCloseAsPolygon, setShowCloseAsPolygon] = useState(false)

    // Mouse position in canvas pixels, for the preview segment; undefined when the cursor is off the map
    const [cursor, setCursor] = useState<{ x: number; y: number }>()
    const lastTouchRef = useRef(0)

    const isDrawing = mode === 'boundary-edit'

    const isNearFirstPoint = (pos: { x: number; y: number } | undefined, z: number, off: { x: number; y: number }, size: { width: number; height: number }) => {
        if (!pos || currentLinePoints.length < 3 || closedAsPolygon) return false
        const [fx, fy] = currentLinePoints[0]
        const dx = off.x + fx * size.width * z - pos.x
        const dy = off.y + fy * size.height * z - pos.y
        return Math.hypot(dx, dy) <= DRAWING.CLOSE_SNAP_PX
    }

    const drawWithPreview = useCallback<ExtraDrawFn>((ctx, canvas, z, off, size) => {
        extraDraw?.(ctx, canvas, z, off, size)
        if (!isDrawing || closedAsPolygon || !cursor) return
        drawPreviewSegment(ctx, currentLinePoints, cursor, isNearFirstPoint(cursor, z, off, size), z, off, size)
    }, [extraDraw, redrawKey, isDrawing, closedAsPolygon, cursor, currentLinePoints])

    const { canvasRef, mapSize, zoom, offset, isDragging, hasMoved, canvasHandlers } = useMap({
        mapId,
        runId,
        extraDraw: drawWithPreview,
        redrawKey: drawWithPreview,
        backgroundToken: '--map-editor-bg'
    })

    const addPointAtCrosshair = () => {
        const coords = getCrosshairWorldCoords(canvasRef, offset, zoom, mapSize)
        setCurrentLinePoints(prev => [...prev, coords])
    }

    const undo = () => {
        if (closedAsPolygon) {
            setClosedAsPolygon(false)
            return
        }
        if (currentLinePoints.length > 0) {
            setCurrentLinePoints(currentLinePoints.slice(0, -1))
        }
    }

    const closeAsPolygon = () => {
        setClosedAsPolygon(true)
        setDrawerOpen(true)
    }

    // Keyboard shortcuts while drawing. Keys typed into the drawer's form fields are left alone.
    useEffect(() => {
        if (!isDrawing) return
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null
            if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(target.tagName))) return

            const isUndo = (e.key === 'z' && (e.ctrlKey || e.metaKey) && !e.shiftKey) || e.key === 'Backspace' || e.key === 'Delete'
            if (isUndo) {
                e.preventDefault()
                undo()
            } else if (e.key === 'Enter' && currentLinePoints.length > 0) {
                e.preventDefault()
                setDrawerOpen(true)
            }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [isDrawing, closedAsPolygon, currentLinePoints])

    const isEmulatedMouse = () => Date.now() - lastTouchRef.current < TOUCH_MOUSE_GUARD_MS

    const toCanvasPos = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const rect = e.currentTarget.getBoundingClientRect()
        return { x: e.clientX - rect.left, y: e.clientY - rect.top }
    }

    const onMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        canvasHandlers.onMouseMove(e)
        if (isDrawing && !isEmulatedMouse()) setCursor(toCanvasPos(e))
    }

    const onMouseLeave = () => {
        canvasHandlers.onMouseLeave()
        setCursor(undefined)
    }

    // A click without panning adds a point at the cursor, or closes the zone on the first point.
    const onMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const wasClick = isDragging && !hasMoved && e.button === 0
        canvasHandlers.onMouseUp()
        if (!isDrawing || !wasClick || !mapSize || closedAsPolygon || isEmulatedMouse()) return

        const pos = toCanvasPos(e)
        if (isNearFirstPoint(pos, zoom, offset, mapSize)) {
            closeAsPolygon()
            return
        }
        setCurrentLinePoints(prev => [...prev, getWorldCoords(pos.x, pos.y, offset, zoom, mapSize)])
    }

    const onTouchStart = (e: React.TouchEvent) => {
        lastTouchRef.current = Date.now()
        setCursor(undefined)
        canvasHandlers.onTouchStart(e)
    }

    const onTouchMove = (e: React.TouchEvent) => {
        lastTouchRef.current = Date.now()
        canvasHandlers.onTouchMove(e)
        if (currentLinePoints.length > 1 && mapSize) {
            const coords = getCrosshairWorldCoords(canvasRef, offset, zoom, mapSize)
            const [fx, fy] = currentLinePoints[0]
            const distance = Math.sqrt((coords[0] - fx) ** 2 + (coords[1] - fy) ** 2)
            setShowCloseAsPolygon(distance < DRAWING.CLOSE_THRESHOLD)
        }
    }

    const onTouchEnd = (e: React.TouchEvent) => {
        lastTouchRef.current = Date.now()
        canvasHandlers.onTouchEnd(e)
        if (isDrawing && !hasMoved) addPointAtCrosshair()
    }

    const getCursor = () => {
        if (!isDrawing) return isDragging ? 'grabbing' : 'grab'
        if (isDragging && hasMoved) return 'grabbing'
        return mapSize && isNearFirstPoint(cursor, zoom, offset, mapSize) ? 'pointer' : 'crosshair'
    }

    return (
        <>
            <canvas
                ref={canvasRef}
                className={styles.canvas}
                onMouseDown={canvasHandlers.onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseLeave}
                onWheel={canvasHandlers.onWheel}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                style={{
                    cursor: getCursor(),
                    touchAction: 'none'
                }}
            />

            {isDrawing && (
                <div className={styles.actionButtons}>
                    <div onClick={undo} className={styles.undo}>
                        <FaUndo size={20} color="var(--text)" />
                    </div>
                    <div onClick={addPointAtCrosshair} className={`${styles.add} ${closedAsPolygon ? styles.disabled : ''}`}>
                        <FaPlus size={40} color="var(--text)" />
                    </div>
                    <div onClick={closeAsPolygon} className={`${styles.closePolygon} ${((currentLinePoints.length > 2) && !closedAsPolygon) ? '' : styles.disabled}`}>
                        <PiBoundingBox size={20} color="var(--text)" />
                    </div>
                </div>
            )}
        </>
    )
}
