import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import styles from './map.module.scss'
import { FaCheck, FaPlus, FaRedo, FaTrash, FaUndo } from 'react-icons/fa'
import { PiBoundingBox } from 'react-icons/pi'
import { FiMaximize, FiZoomIn, FiZoomOut } from 'react-icons/fi'
import { DRAWING } from '../../components/map/constants'
import type { NoGoLine, Point, UseState, Zone } from '../../components/map/types'
import { edgeMidpoints, visibleMidpoints, toScreen, getCrosshairWorldCoords, getWorldCoords, hasCoarsePointer, hasFinePointer, hitTestBoundary, hitTestHandle, hitTestVertex } from '../../components/map/utils'
import { useMap, type ExtraDrawFn } from '../../components/map/useMap'
import { drawEditHandles, drawPreviewSegment } from '../../components/map/drawingFunctions'

// Single source of truth for the page's mode union — map.tsx imports this rather
// than declaring its own copy.
export type MapMode = 'maps' | 'map-edit' | 'boundaries' | 'boundary-info' | 'boundary-edit'

// Lets the side panel change the shape through the canvas, so the change gets an undo step
export interface MapCanvasHandle {
    setClosed: (closed: boolean) => void
}

// Modes in which clicking/tapping a boundary on the map selects it
const SELECTABLE_MODES: MapMode[] = ['boundaries', 'boundary-info']

// Shortcut hints in the toolbar tooltips, in the platform's notation
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform)
const UNDO_KEYS = IS_MAC ? '⌘Z' : 'Ctrl+Z'
const REDO_KEYS = IS_MAC ? '⇧⌘Z' : 'Ctrl+Y'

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
    boundaries: (NoGoLine | Zone)[]
    hoveredBoundaryId?: string
    onHoverBoundary: (id: string | undefined) => void
    // id of the boundary that was clicked, undefined for a click on empty map
    onSelectBoundary: (id: string | undefined) => void
    // Double-click on a boundary (mouse): open it for editing
    onEditBoundary: (id: string) => void
    // Colour of the boundary being drawn
    drawColor?: string
    // Bring this map point into view when `key` changes (e.g. a selection the drawer would cover)
    focus?: { point: Point; key: number }
    // Pixels at the bottom of the canvas covered by the bottom sheet (mobile)
    obscuredBottom: number
    // The drawing tools are hidden while the bottom sheet covers the map (mobile)
    showTools: boolean
    handleRef?: React.Ref<MapCanvasHandle>
}

type Pos = { x: number; y: number }

// Owns everything that genuinely can't exist without a selected map: the hook, the
// canvas element + its pan/zoom handlers, and the boundary-drawing action buttons
// (they all need canvasRef/zoom/offset to translate screen taps into map coords).
//
// Two ways to draw a boundary:
// - touch: pan the map under the centre crosshair, tap (or press "+") to add a point;
//   tap a vertex to select it, then drag it to move it or delete it with the toolbar button
// - mouse: click on the map to add a point at the cursor, click the first point to
//   close a zone; drag a vertex to move it, drag/click an edge midpoint to insert one,
//   right-click a vertex to delete it; Backspace / Ctrl+Z undo, Ctrl+Shift+Z / Ctrl+Y redo,
//   Enter finishes drawing
// Outside drawing, clicking or tapping a boundary selects it.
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
    setDrawerOpen,
    boundaries,
    hoveredBoundaryId,
    onHoverBoundary,
    onSelectBoundary,
    onEditBoundary,
    drawColor,
    focus,
    obscuredBottom,
    showTools,
    handleRef
}: MapCanvasProps) {
    const { t } = useTranslation()
    // TODO: decide on how exactly i want this to work, for now just show the button if there is at least 3 points.
    const [showCloseAsPolygon, setShowCloseAsPolygon] = useState(false)

    // Mouse position in canvas pixels while drawing; undefined when the cursor is off the map
    const [cursor, setCursor] = useState<Pos>()
    const lastTouchRef = useRef(0)
    // The current gesture used two fingers, so lifting them is not a tap
    const multiTouchRef = useRef(false)

    // Vertex being dragged with the mouse. `moved` tells a drag from a click on the handle;
    // `recorded` is set once the drag has its undo snapshot (a midpoint insert already has one).
    const vertexDragRef = useRef<{ index: number; start: Pos; moved: boolean; recorded: boolean } | null>(null)
    const [draggedVertex, setDraggedVertex] = useState<number>()

    // Touch: a vertex is selected with a tap first, and only the selected one can be dragged.
    // Otherwise panning would grab the point just added, which sits right under the crosshair.
    const [selectedVertex, setSelectedVertex] = useState<number>()
    // `grab` is the distance from the finger to the vertex, kept so it doesn't jump under the finger
    const touchDragRef = useRef<{ index: number; start: Pos; grab: Pos; moved: boolean } | null>(null)

    const isDrawing = mode === 'boundary-edit'
    const isSelectable = SELECTABLE_MODES.includes(mode)
    const showHandles = isDrawing && hasFinePointer()
    const canClose = currentLinePoints.length > 2 && !closedAsPolygon

    const isNearFirstPoint = (pos: Pos | undefined, z: number, off: Pos, size: { width: number; height: number }) => {
        if (!pos || !canClose) return false
        const [fx, fy] = currentLinePoints[0]
        const dx = off.x + fx * size.width * z - pos.x
        const dy = off.y + fy * size.height * z - pos.y
        return Math.hypot(dx, dy) <= DRAWING.CLOSE_SNAP_PX
    }

    const drawWithPreview = useCallback<ExtraDrawFn>((ctx, canvas, z, off, size) => {
        extraDraw?.(ctx, canvas, z, off, size)
        if (!isDrawing) return

        const vp = { zoom: z, offset: off, mapSize: size }
        const hovered = showHandles && cursor && draggedVertex === undefined
            ? hitTestHandle(currentLinePoints, closedAsPolygon, cursor, vp)
            : undefined
        const onFirstToClose = hovered?.kind === 'vertex' && hovered.index === 0 && canClose

        if (showHandles || hasCoarsePointer()) {
            // Edge midpoints only react to the mouse
            const midpoints = showHandles ? visibleMidpoints(currentLinePoints, closedAsPolygon, vp) : []
            drawEditHandles(ctx, currentLinePoints, midpoints, hovered, z, off, size, selectedVertex)
        }
        if (!closedAsPolygon && cursor && draggedVertex === undefined && (!hovered || onFirstToClose)) {
            drawPreviewSegment(ctx, currentLinePoints, cursor, isNearFirstPoint(cursor, z, off, size), z, off, size, drawColor)
        }
    }, [extraDraw, redrawKey, isDrawing, showHandles, closedAsPolygon, cursor, currentLinePoints, draggedVertex, selectedVertex, drawColor])

    const { canvasRef, mapSize, zoom, offset, isDragging, hasMoved, canvasHandlers, resetView, panBy, zoomAtCenter } = useMap({
        mapId,
        runId,
        extraDraw: drawWithPreview,
        redrawKey: drawWithPreview,
        backgroundToken: '--map-editor-bg',
        obscuredBottom
    })

    const viewport = mapSize && { zoom, offset, mapSize }

    // Undo history: a snapshot of the shape before each edit (add, close, move, insert,
    // delete), so every step can be taken back. Undo moves the current shape onto the
    // redo stack; any new edit clears it. Both start empty each time drawing starts.
    type Snapshot = { points: Point[]; closed: boolean }
    const [history, setHistory] = useState<{ drawing: boolean; undo: Snapshot[]; redo: Snapshot[] }>(
        { drawing: isDrawing, undo: [], redo: [] })
    // Reset while rendering (React's pattern for state derived from a prop change)
    if (history.drawing !== isDrawing) {
        setHistory({ drawing: isDrawing, undo: [], redo: [] })
        setSelectedVertex(undefined)
    }
    const canRedo = history.redo.length > 0
    // Mirrors undo(): history first, else unclose / drop the last point
    const canUndo = history.undo.length > 0 || closedAsPolygon || currentLinePoints.length > 0

    const current = (): Snapshot => ({ points: currentLinePoints, closed: closedAsPolygon })
    const restore = (s: Snapshot) => {
        setSelectedVertex(undefined)
        setCurrentLinePoints(s.points)
        setClosedAsPolygon(s.closed)
    }
    const record = () => {
        const snapshot = current()
        setHistory(h => ({ ...h, undo: [...h.undo, snapshot], redo: [] }))
    }

    const addPointAtCrosshair = () => {
        record()
        const coords = getCrosshairWorldCoords(canvasRef, offset, zoom, mapSize)
        setCurrentLinePoints(prev => [...prev, coords])
    }

    // A zone left with fewer than 3 vertices becomes a line again.
    const deleteVertex = (index: number) => {
        record()
        if (closedAsPolygon && currentLinePoints.length <= 3) setClosedAsPolygon(false)
        setCurrentLinePoints(prev => prev.filter((_, i) => i !== index))
        setSelectedVertex(undefined)
    }

    const undo = () => {
        const previous = history.undo.at(-1)
        // Nothing recorded yet (editing an existing boundary): take its shape apart step by step
        const fallback = !previous && (closedAsPolygon
            ? { points: currentLinePoints, closed: false }
            : currentLinePoints.length > 0 ? { points: currentLinePoints.slice(0, -1), closed: false } : undefined)
        const target = previous || fallback
        if (!target) return
        const snapshot = current()
        setHistory(h => ({ ...h, undo: previous ? h.undo.slice(0, -1) : h.undo, redo: [...h.redo, snapshot] }))
        restore(target)
    }

    const redo = () => {
        const next = history.redo.at(-1)
        if (!next) return
        const snapshot = current()
        setHistory(h => ({ ...h, undo: [...h.undo, snapshot], redo: h.redo.slice(0, -1) }))
        restore(next)
    }

    useImperativeHandle(handleRef, () => ({
        setClosed: (closed: boolean) => {
            if (closed === closedAsPolygon) return
            record()
            setClosedAsPolygon(closed)
        }
    }), [closedAsPolygon, currentLinePoints])

    // Bring the focus point into the visible part of the map, unless it already is
    useEffect(() => {
        const canvas = canvasRef.current
        if (!focus || !canvas || !viewport) return
        const s = toScreen(focus.point, viewport)
        const w = canvas.clientWidth
        const visibleHeight = canvas.clientHeight - obscuredBottom
        const MARGIN = 40
        if (s.x >= MARGIN && s.x <= w - MARGIN && s.y >= MARGIN && s.y <= visibleHeight - MARGIN) return
        panBy(w / 2 - s.x, visibleHeight / 2 - s.y)
    }, [focus?.key])

    const closeAsPolygon = () => {
        record()
        setClosedAsPolygon(true)
        setDrawerOpen(true)
    }

    // Keyboard shortcuts while drawing. Keys typed into the drawer's form fields are left alone.
    useEffect(() => {
        if (!isDrawing) return
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null
            if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
            // A focused button (e.g. after picking the type) keeps Enter for itself, not undo/redo
            const onButton = target?.tagName === 'BUTTON'

            const mod = e.ctrlKey || e.metaKey
            const key = e.key.toLowerCase() // Shift turns 'z' into 'Z'
            const isRedo = mod && ((key === 'z' && e.shiftKey) || key === 'y')
            const isUndo = (mod && key === 'z' && !e.shiftKey) || e.key === 'Backspace' || e.key === 'Delete'
            if (isRedo) {
                e.preventDefault()
                redo()
            } else if (isUndo) {
                e.preventDefault()
                undo()
            } else if (e.key === 'Enter' && !onButton && currentLinePoints.length > 0) {
                e.preventDefault()
                setDrawerOpen(true)
            }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [isDrawing, closedAsPolygon, currentLinePoints, history])

    const isEmulatedMouse = () => Date.now() - lastTouchRef.current < TOUCH_MOUSE_GUARD_MS

    const toCanvasPos = (e: { clientX: number; clientY: number }): Pos => {
        const rect = canvasRef.current!.getBoundingClientRect()
        return { x: e.clientX - rect.left, y: e.clientY - rect.top }
    }

    const endVertexDrag = () => {
        vertexDragRef.current = null
        setDraggedVertex(undefined)
    }

    // A press on a vertex or edge midpoint starts editing it instead of panning the map.
    const onMouseDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!isEmulatedMouse()) setSelectedVertex(undefined)
        if (showHandles && viewport && e.button === 0 && !isEmulatedMouse()) {
            const pos = toCanvasPos(e)
            const hit = hitTestHandle(currentLinePoints, closedAsPolygon, pos, viewport)
            if (hit) {
                let index = hit.index
                if (hit.kind === 'midpoint') {
                    record()
                    // Insert the new vertex right away, so a plain click on a midpoint also adds it
                    index = hit.index + 1
                    const mid = edgeMidpoints(currentLinePoints, closedAsPolygon)[hit.index]
                    setCurrentLinePoints(prev => [...prev.slice(0, index), mid, ...prev.slice(index)])
                }
                vertexDragRef.current = { index, start: pos, moved: false, recorded: hit.kind === 'midpoint' }
                setDraggedVertex(index)
                return
            }
        }
        canvasHandlers.onMouseDown(e)
    }

    const onMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const drag = vertexDragRef.current
        if (drag && mapSize) {
            const pos = toCanvasPos(e)
            if (!drag.moved && Math.hypot(pos.x - drag.start.x, pos.y - drag.start.y) < DRAWING.MIN_MOVEMENT) return
            drag.moved = true
            if (!drag.recorded) {
                record()
                drag.recorded = true
            }
            const coords = getWorldCoords(pos.x, pos.y, offset, zoom, mapSize)
            setCurrentLinePoints(prev => prev.map((p, i) => i === drag.index ? coords : p))
            setCursor(pos)
            return
        }

        canvasHandlers.onMouseMove(e)
        if (isEmulatedMouse()) return
        if (isDrawing) setCursor(toCanvasPos(e))
        else if (isSelectable && viewport && !isDragging) onHoverBoundary(hitTestBoundary(boundaries, toCanvasPos(e), viewport))
    }

    const onMouseLeave = () => {
        if (vertexDragRef.current) endVertexDrag()
        canvasHandlers.onMouseLeave()
        setCursor(undefined)
        if (isSelectable) onHoverBoundary(undefined)
    }

    // A click without panning: while drawing it adds a point at the cursor (or closes the
    // zone on the first point), otherwise it selects the boundary under the cursor.
    const onMouseUp = (e: React.MouseEvent<HTMLCanvasElement>) => {
        const drag = vertexDragRef.current
        if (drag) {
            endVertexDrag()
            if (!drag.moved && drag.index === 0 && canClose) closeAsPolygon()
            return
        }

        const wasClick = isDragging && !hasMoved && e.button === 0
        canvasHandlers.onMouseUp()
        if (!wasClick || !mapSize || !viewport || isEmulatedMouse()) return

        const pos = toCanvasPos(e)
        if (isSelectable) {
            onSelectBoundary(hitTestBoundary(boundaries, pos, viewport))
            return
        }
        if (!isDrawing || closedAsPolygon) return
        if (isNearFirstPoint(pos, zoom, offset, mapSize)) {
            closeAsPolygon()
            return
        }
        record()
        setCurrentLinePoints(prev => [...prev, getWorldCoords(pos.x, pos.y, offset, zoom, mapSize)])
    }

    // Right-click on a vertex deletes it.
    const onContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!showHandles || !viewport || isEmulatedMouse()) return
        const hit = hitTestHandle(currentLinePoints, closedAsPolygon, toCanvasPos(e), viewport)
        if (hit?.kind !== 'vertex') return
        e.preventDefault()
        deleteVertex(hit.index)
    }

    const onTouchStart = (e: React.TouchEvent) => {
        lastTouchRef.current = Date.now()
        multiTouchRef.current = e.touches.length > 1
        touchDragRef.current = null
        setCursor(undefined)
        if (isDrawing && viewport && selectedVertex !== undefined && e.touches.length === 1) {
            const pos = toCanvasPos(e.touches[0])
            const s = toScreen(currentLinePoints[selectedVertex], viewport)
            const grab = { x: s.x - pos.x, y: s.y - pos.y }
            if (Math.hypot(grab.x, grab.y) <= DRAWING.TOUCH_HANDLE_HIT_PX) {
                touchDragRef.current = { index: selectedVertex, start: pos, grab, moved: false }
                return
            }
        }
        canvasHandlers.onTouchStart(e)
    }

    const onTouchMove = (e: React.TouchEvent) => {
        lastTouchRef.current = Date.now()
        const drag = touchDragRef.current
        if (drag && mapSize) {
            const pos = toCanvasPos(e.touches[0])
            if (!drag.moved) {
                if (Math.hypot(pos.x - drag.start.x, pos.y - drag.start.y) < DRAWING.MIN_MOVEMENT) return
                drag.moved = true
                record()
            }
            const coords = getWorldCoords(pos.x + drag.grab.x, pos.y + drag.grab.y, offset, zoom, mapSize)
            setCurrentLinePoints(prev => prev.map((p, i) => i === drag.index ? coords : p))
            return
        }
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
        const drag = touchDragRef.current
        touchDragRef.current = null
        if (drag?.moved) return
        if (!drag) canvasHandlers.onTouchEnd(e)
        if (hasMoved || multiTouchRef.current) return
        if (isDrawing) {
            const hit = viewport && hitTestVertex(currentLinePoints, toCanvasPos(e.changedTouches[0]), viewport, DRAWING.TOUCH_HANDLE_HIT_PX)
            // Tapping the selected vertex again, or anywhere else, only clears the selection
            if (hit !== undefined || selectedVertex !== undefined) {
                setSelectedVertex(hit === selectedVertex ? undefined : hit)
                return
            }
            // A closed zone takes no more points (same as the "+" button and mouse clicks)
            if (!closedAsPolygon) addPointAtCrosshair()
        } else if (isSelectable && viewport && e.touches.length === 0 && e.changedTouches.length === 1) {
            onSelectBoundary(hitTestBoundary(boundaries, toCanvasPos(e.changedTouches[0]), viewport))
        }
    }

    const onDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!isSelectable || !viewport || isEmulatedMouse()) return
        const id = hitTestBoundary(boundaries, toCanvasPos(e), viewport)
        if (id) onEditBoundary(id)
    }

    const getCursor = () => {
        if (draggedVertex !== undefined || (isDragging && hasMoved)) return 'grabbing'
        if (!isDrawing) return isSelectable && hoveredBoundaryId ? 'pointer' : isDragging ? 'grabbing' : 'grab'

        const hovered = showHandles && cursor && viewport ? hitTestHandle(currentLinePoints, closedAsPolygon, cursor, viewport) : undefined
        if (hovered?.kind === 'vertex') return hovered.index === 0 && canClose ? 'pointer' : 'grab'
        if (hovered?.kind === 'midpoint') return 'copy'
        return mapSize && isNearFirstPoint(cursor, zoom, offset, mapSize) ? 'pointer' : 'crosshair'
    }

    return (
        <>
            <canvas
                ref={canvasRef}
                className={styles.canvas}
                onMouseDown={onMouseDown}
                onMouseMove={onMouseMove}
                onMouseUp={onMouseUp}
                onMouseLeave={onMouseLeave}
                onContextMenu={onContextMenu}
                onDoubleClick={onDoubleClick}
                onTouchStart={onTouchStart}
                onTouchMove={onTouchMove}
                onTouchEnd={onTouchEnd}
                style={{
                    cursor: getCursor(),
                    touchAction: 'none'
                }}
            />

            <div className={styles.viewControls} role="toolbar">
                {/* Touch screens zoom with a pinch; the buttons only show for mouse/trackpad */}
                <button type="button" className={styles.zoomButton} onClick={() => zoomAtCenter(1.4)} title={t('map.zoomIn')} aria-label={t('map.zoomIn')}>
                    <FiZoomIn size={18} />
                </button>
                <button type="button" className={styles.zoomButton} onClick={() => zoomAtCenter(1 / 1.4)} title={t('map.zoomOut')} aria-label={t('map.zoomOut')}>
                    <FiZoomOut size={18} />
                </button>
                <button type="button" onClick={resetView} title={t('map.fitMap')} aria-label={t('map.fitMap')}>
                    <FiMaximize size={18} />
                </button>
            </div>

            {/* Each tool is a round icon with a caption below it (touch has no tooltips);
                on desktop the captions give way to tooltips in a compact toolbar. */}
            {isDrawing && showTools && (
                <div className={styles.actionButtons} role="toolbar">
                    <button type="button" onClick={undo} disabled={!canUndo}
                        title={`${t('map.undo')} (${UNDO_KEYS})`} aria-label={t('map.undo')}>
                        <span className={styles.icon}><FaUndo size={20} /></span>
                        <span className={styles.caption}>{t('map.undo')}</span>
                    </button>
                    <button type="button" onClick={redo} disabled={!canRedo}
                        title={`${t('map.redo')} (${REDO_KEYS})`} aria-label={t('map.redo')}>
                        <span className={styles.icon}><FaRedo size={20} /></span>
                        <span className={styles.caption}>{t('map.redo')}</span>
                    </button>
                    {/* A selected vertex swaps "add" for "delete"; a closed zone takes no more points */}
                    {selectedVertex !== undefined ? (
                        <button type="button" onClick={() => deleteVertex(selectedVertex)} className={`${styles.add} ${styles.deletePoint}`}
                            title={t('map.deletePoint')} aria-label={t('map.deletePoint')}>
                            <span className={styles.icon}><FaTrash size={24} /></span>
                            <span className={styles.caption}>{t('common.delete')}</span>
                        </button>
                    ) : !closedAsPolygon && (
                        <button type="button" onClick={addPointAtCrosshair} className={styles.add}
                            title={t('map.addPoint')} aria-label={t('map.addPoint')}>
                            <span className={styles.icon}><FaPlus size={28} /></span>
                            <span className={styles.caption}>{t('map.addPointShort')}</span>
                        </button>
                    )}
                    <button type="button" onClick={closeAsPolygon} disabled={!canClose}
                        title={t('map.closeZone')} aria-label={t('map.closeZone')}>
                        <span className={styles.icon}><PiBoundingBox size={20} /></span>
                        <span className={styles.caption}>{t('map.closeZoneShort')}</span>
                    </button>
                    {/* Mobile: brings the bottom sheet back up (desktop shows the panel all along) */}
                    <button type="button" onClick={() => setDrawerOpen(true)} className={styles.done}
                        title={t('map.finishDrawing')} aria-label={t('map.finishDrawing')}>
                        <span className={styles.icon}><FaCheck size={20} /></span>
                        <span className={styles.caption}>{t('map.finishDrawing')}</span>
                    </button>
                </div>
            )}
        </>
    )
}
