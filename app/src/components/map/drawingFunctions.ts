import { COLORS, DRAWING, readMapToken } from './constants'
import type { Zone, NoGoLine, Point } from './types'
import { normalizeHex, withAlpha } from './color'
import dockUrl from '../../assets/dock.svg'
import type { Neato } from '../../types'

/* ---------------- SHAPE TYPES ---------------- */

export type CellShape = 'heart' | 'circle' | 'square'

/* ---------------- SHAPE CACHE ---------------- */

const SHAPE_CACHE = new Map<string, Path2D>()

function getShape(type: CellShape, size: number): Path2D {
    const key = `${type}:${size}`

    const cached = SHAPE_CACHE.get(key)
    if (cached) return cached

    const path = new Path2D()
    const s = size
    const cx = 0
    const cy = 0

    if (type === 'square') {
        path.rect(-s, -s, s * 2, s * 2)
    }
    
    else if (type === 'circle') {
        path.arc(cx, cy, s / 2, 0, Math.PI * 2)
    }

    else if (type === 'heart') {
        path.moveTo(cx, cy + s / 4)
        path.bezierCurveTo(
            cx - s / 2, cy - s / 4,
            cx - s, cy + s / 2,
            cx, cy + s
        )
        path.bezierCurveTo(
            cx + s, cy + s / 2,
            cx + s / 2, cy - s / 4,
            cx, cy + s / 4
        )
    }

    SHAPE_CACHE.set(key, path)
    return path
}

/* ---------------- VIEWPORT ---------------- */

function getVisibleBounds(
    canvas: HTMLCanvasElement,
    zoom: number,
    offset: { x: number; y: number }
) {
    return {
        minX: Math.floor((-offset.x) / zoom),
        minY: Math.floor((-offset.y) / zoom),
        maxX: Math.ceil((canvas.clientWidth - offset.x) / zoom),
        maxY: Math.ceil((canvas.clientHeight - offset.y) / zoom)
    }
}

/* ---------------- MAIN MAP ---------------- */
const GOLDEN_RATIO_CONJUGATE = 0.6180339887498949

// Deterministic, distinct color per raw path-map pixel value — same value
// always gets the same color, so we don't need to ship/parse runmap.json's
// "legend" on the frontend at all.
export function colorForPathValue(value: number): string {
    const hue = (value * GOLDEN_RATIO_CONJUGATE) % 1
    // Saturation / lightness come from the theme (--map-run-sat / --map-run-light
    // in theme.css) so dark and light mode can pick the tone that contrasts
    // best with their floor and surround. Fallback = the original dark-mode look.
    const sat = parseFloat(COLORS.RUN_SAT) || 75
    const light = parseFloat(COLORS.RUN_LIGHT) || 55
    return `hsl(${Math.round(hue * 360)}, ${sat}%, ${light}%)`
}

// Build the set of raw path-map values to skip when overlaying the run.
// `ignoreCount` = how many of the *lowest* distinct non-zero values to
// treat as noise (e.g. ignoreCount=1 hides whichever path value is
// smallest, ignoreCount=2 hides the two smallest, etc).
// Build the set of raw path-map values to skip when overlaying the run.
// `ignoreCount` = how many of the *highest* distinct non-zero values to
// treat as noise (e.g. ignoreCount=1 hides whichever path value is
// largest, ignoreCount=2 hides the two largest, etc).
export function computeIgnoredRunValues(runCells: number[] | null, ignoreCount: number): Set<number> {
    if (!runCells || ignoreCount <= 0) return new Set()

    const distinct = Array.from(new Set(runCells.filter(v => v !== 0))).sort((a, b) => b - a) // descending now
    return new Set(distinct.slice(0, ignoreCount))
}


interface RunOverlayOptions {
    getRunColor?: (value: number) => string
    ignoreRunValues?: Set<number>
    opacity?: number
}

export function drawMap(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement,
    cells: number[],
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
    shape: CellShape = 'circle',
    runCells?: number[] | null,
    runOptions?: RunOverlayOptions,
    backgroundToken?: string
) {
    ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight)

    // The map is drawn like an image: always on its own background so the
    // wall/floor colours keep the same contrast in every app theme.
    ctx.fillStyle = backgroundToken ? readMapToken(backgroundToken) : COLORS.BACKGROUND
    ctx.fillRect(0, 0, canvas.clientWidth, canvas.clientHeight)

    const bounds = getVisibleBounds(canvas, zoom, offset)

    const startX = Math.max(0, bounds.minX)
    const startY = Math.max(0, bounds.minY)
    const endX = Math.min(mapSize.width, bounds.maxX)
    const endY = Math.min(mapSize.height, bounds.maxY)

    // Only trust the overlay if it's genuinely the same grid as the floor map.
    const hasRun = !!runCells && runCells.length === cells.length
    const getRunColor = runOptions?.getRunColor ?? colorForPathValue
    const ignoreRunValues = runOptions?.ignoreRunValues
    const runOpacity = runOptions?.opacity ?? (parseFloat(COLORS.RUN_OPACITY) || DRAWING.RUN_OVERLAY_OPACITY)

    const scale = zoom
    const ox = offset.x
    const oy = offset.y
    const size = Math.max(1, scale * 0.5)
    const floorSize = Math.max(1, scale * 0.45)
    const wallSize = Math.max(1.5, scale * 0.75)

    for (let y = startY; y < endY; y++) {
        const row = y * mapSize.width

        for (let x = startX; x < endX; x++) {
            const idx = row + x
            const floorValue = cells[idx]
            const cx = ox + x * scale + scale / 2
            const cy = oy + y * scale + scale / 2

            // 1. Floor map is ALWAYS drawn (unless truly unexplored) — this
            //    is the base layer regardless of whether a run is loaded.
            if (floorValue !== 0) {
                const isWall = floorValue !== 1
                ctx.fillStyle = isWall ? COLORS.WALL : COLORS.EMPTY
                ctx.save()
                ctx.translate(cx, cy)
                ctx.fill(getShape(shape, isWall ? wallSize : floorSize))
                ctx.restore()
            }

            // 2. Run/path overlay — blended on top at reduced opacity, never
            //    replacing the floor color outright.
            if (hasRun) {
                const runValue = runCells![idx]
                if (runValue !== 0 && !ignoreRunValues?.has(runValue)) {
                    ctx.save()
                    ctx.globalAlpha = runOpacity
                    ctx.fillStyle = getRunColor(runValue)
                    ctx.translate(cx, cy)
                    ctx.fill(getShape(shape, size))
                    ctx.restore()
                }
            }
        }
    }
}

// /* ---------------- GRID ---------------- */

// function drawGrid(
//     ctx: CanvasRenderingContext2D,
//     zoom: number,
//     offset: { x: number; y: number },
//     canvas: HTMLCanvasElement
// ) {
//     ctx.strokeStyle = COLORS.GRID
//     ctx.lineWidth = DRAWING.GRID_LINE_WIDTH

//     const bounds = getVisibleBounds(canvas, zoom, offset)

//     const startX = Math.max(0, bounds.minX)
//     const startY = Math.max(0, bounds.minY)
//     const endX = Math.min(mapData.width, bounds.maxX)
//     const endY = Math.min(mapData.height, bounds.maxY)

//     const ox = offset.x
//     const oy = offset.y

//     for (let y = startY; y <= endY; y++) {
//         ctx.beginPath()
//         ctx.moveTo(ox + startX * zoom, oy + y * zoom)
//         ctx.lineTo(ox + endX * zoom, oy + y * zoom)
//         ctx.stroke()
//     }

//     for (let x = startX; x <= endX; x++) {
//         ctx.beginPath()
//         ctx.moveTo(ox + x * zoom, oy + startY * zoom)
//         ctx.lineTo(ox + x * zoom, oy + endY * zoom)
//         ctx.stroke()
//     }
// }

/* ---------------- ZONES ---------------- */

function drawZone(
    ctx: CanvasRenderingContext2D,
    zone: Zone,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    if (zone.vertices.length < 3) return

    // Outline in the zone's colour; interior in the same colour at low alpha so
    // the floor cells stay visible. Both go through the colour helpers: an
    // invalid fillStyle would be silently ignored by the canvas and the
    // interior would keep whatever opaque colour was set before.
    const outline = normalizeHex(zone.color) ?? COLORS.LINE_COLOR
    ctx.fillStyle = withAlpha(zone.color, DRAWING.ZONE_FILL_ALPHA, COLORS.POLYGON_FILL)
    ctx.strokeStyle = outline

    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom

    ctx.beginPath()

    const first = zone.vertices[0]
    ctx.moveTo(offset.x + first[0] * sx, offset.y + first[1] * sy)

    for (let i = 1; i < zone.vertices.length; i++) {
        const p = zone.vertices[i]
        ctx.lineTo(offset.x + p[0] * sx, offset.y + p[1] * sy)
    }

    ctx.closePath()
    ctx.fill()
    ctx.stroke()
}

export function drawZones(
    ctx: CanvasRenderingContext2D,
    zones: Zone[],
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    // ctx.fillStyle = COLORS.POLYGON_FILL
    // ctx.strokeStyle = COLORS.LINE_COLOR
    ctx.lineWidth = Math.max(DRAWING.MIN_LINE_WIDTH, zoom * DRAWING.POLYGON_LINE_WIDTH_SCALE)

    for (const p of zones) {
        drawZone(ctx, p, zoom, offset, mapSize)
    }
}

/* ---------------- POLYLINES ---------------- */

function drawNoGoLine(
    ctx: CanvasRenderingContext2D,
    nogoLine: NoGoLine,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    if (nogoLine.vertices.length < 2) return

    ctx.strokeStyle = normalizeHex(nogoLine.color) ?? COLORS.LINE_COLOR

    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom

    ctx.beginPath()

    const first = nogoLine.vertices[0]
    ctx.moveTo(offset.x + first[0] * sx, offset.y + first[1] * sy)

    for (let i = 1; i < nogoLine.vertices.length; i++) {
        const p = nogoLine.vertices[i]
        ctx.lineTo(offset.x + p[0] * sx, offset.y + p[1] * sy)
    }

    ctx.stroke()
}

export function drawNoGoLines(
    ctx: CanvasRenderingContext2D,
    nogoLines: NoGoLine[],
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    // ctx.strokeStyle = COLORS.LINE_COLOR
    ctx.lineWidth = Math.max(DRAWING.MIN_LINE_WIDTH, zoom * DRAWING.POLYLINE_LINE_WIDTH_SCALE)

    for (const p of nogoLines) {
        drawNoGoLine(ctx, p, zoom, offset, mapSize)
    }
}

/* ---------------- IN PROGRESS ---------------- */

export function drawInProgressPolyline(
    ctx: CanvasRenderingContext2D,
    pts: Point[],
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
    color?: string, // the boundary's colour; falls back to the in-progress token
) {
    if (!pts.length) return
    const stroke = normalizeHex(color) ?? COLORS.IN_PROGRESS

    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom

    ctx.strokeStyle = stroke
    ctx.lineWidth = Math.max(DRAWING.MIN_LINE_WIDTH, zoom * DRAWING.IN_PROGRESS_LINE_WIDTH_SCALE)

    if (pts.length > 1) {
        ctx.beginPath()

        const first = pts[0]
        ctx.moveTo(offset.x + first[0] * sx, offset.y + first[1] * sy)

        for (let i = 1; i < pts.length; i++) {
            const p = pts[i]
            ctx.lineTo(offset.x + p[0] * sx, offset.y + p[1] * sy)
        }

        ctx.stroke()
    }

    ctx.fillStyle = stroke

    for (const p of pts) {
        ctx.beginPath()
        ctx.arc(
            offset.x + p[0] * sx,
            offset.y + p[1] * sy,
            DRAWING.POINT_RADIUS,
            0,
            Math.PI * 2
        )
        ctx.fill()
    }
}

// Mouse drawing: dashed segment from the last placed point to the cursor. When the
// cursor snaps to the first point, that point gets a ring to show a click closes the zone.
export function drawPreviewSegment(
    ctx: CanvasRenderingContext2D,
    pts: Point[],
    cursor: { x: number; y: number },
    snapToFirst: boolean,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
    color?: string,
) {
    if (!pts.length) return
    const stroke = normalizeHex(color) ?? COLORS.IN_PROGRESS

    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom
    const toScreen = (p: Point) => ({ x: offset.x + p[0] * sx, y: offset.y + p[1] * sy })
    const last = toScreen(pts[pts.length - 1])
    const first = toScreen(pts[0])
    const target = snapToFirst ? first : cursor

    ctx.save()
    ctx.strokeStyle = stroke
    ctx.lineWidth = Math.max(DRAWING.MIN_LINE_WIDTH, zoom * DRAWING.IN_PROGRESS_LINE_WIDTH_SCALE)
    ctx.globalAlpha = 0.7
    ctx.setLineDash([6, 6])
    ctx.beginPath()
    ctx.moveTo(last.x, last.y)
    ctx.lineTo(target.x, target.y)
    ctx.stroke()
    ctx.restore()

    if (snapToFirst) {
        ctx.save()
        ctx.strokeStyle = stroke
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.arc(first.x, first.y, DRAWING.CLOSE_SNAP_PX, 0, Math.PI * 2)
        ctx.stroke()
        ctx.restore()
    }
}

// Mouse editing: a draggable handle on every vertex and a smaller one on every edge
// midpoint (drag or click it to insert a vertex). The hovered handle is drawn larger.
// Touch editing: vertex handles only, with a ring around the selected one.
export function drawEditHandles(
    ctx: CanvasRenderingContext2D,
    pts: Point[],
    midpoints: (Point | null)[], // null: no handle on that edge (see visibleMidpoints)
    hovered: { kind: 'vertex' | 'midpoint'; index: number } | undefined,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
    selected?: number,
) {
    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom
    const handle = (p: Point, radius: number, filled: boolean) => {
        ctx.beginPath()
        ctx.arc(offset.x + p[0] * sx, offset.y + p[1] * sy, radius, 0, Math.PI * 2)
        ctx.fillStyle = filled ? COLORS.IN_PROGRESS : COLORS.BACKGROUND
        ctx.fill()
        ctx.stroke()
    }

    ctx.save()
    ctx.strokeStyle = COLORS.IN_PROGRESS
    ctx.lineWidth = 2

    ctx.globalAlpha = 0.75
    midpoints.forEach((p, i) => {
        if (!p) return
        const isHovered = hovered?.kind === 'midpoint' && hovered.index === i
        handle(p, DRAWING.MIDPOINT_HANDLE_RADIUS * (isHovered ? 1.5 : 1), isHovered)
    })

    ctx.globalAlpha = 1
    pts.forEach((p, i) => {
        const isHovered = hovered?.kind === 'vertex' && hovered.index === i
        handle(p, DRAWING.VERTEX_HANDLE_RADIUS * (isHovered ? 1.4 : 1), true)
    })

    const s = selected !== undefined ? pts[selected] : undefined
    if (s) {
        ctx.beginPath()
        ctx.arc(offset.x + s[0] * sx, offset.y + s[1] * sy, DRAWING.VERTEX_HANDLE_RADIUS * 2.5, 0, Math.PI * 2)
        ctx.lineWidth = 3
        ctx.stroke()
    }
    ctx.restore()
}

// Hovered / selected boundary: a wide translucent halo in its own colour under a
// normal-width outline, so it stands out without changing its look.
export function drawBoundaryHighlight(
    ctx: CanvasRenderingContext2D,
    boundary: Zone | NoGoLine,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    if (boundary.vertices.length < 2) return
    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom
    const color = normalizeHex(boundary.color) ?? COLORS.LINE_COLOR
    const baseWidth = Math.max(DRAWING.MIN_LINE_WIDTH, zoom * DRAWING.POLYLINE_LINE_WIDTH_SCALE)

    ctx.save()
    ctx.beginPath()
    boundary.vertices.forEach((p, i) => {
        const x = offset.x + p[0] * sx
        const y = offset.y + p[1] * sy
        if (i === 0) ctx.moveTo(x, y)
        else ctx.lineTo(x, y)
    })
    if (boundary.type === 'polygon') {
        ctx.closePath()
        ctx.fillStyle = withAlpha(boundary.color, DRAWING.ZONE_FILL_ALPHA, COLORS.POLYGON_FILL)
        ctx.fill()
    }
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.strokeStyle = color
    ctx.globalAlpha = 0.35
    ctx.lineWidth = baseWidth + 10
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.lineWidth = baseWidth
    ctx.stroke()
    ctx.restore()
}

// Boundary names on the map: zones at their (area) centroid, lines at the middle of
// their longest segment. A label is only drawn when it fits inside the zone / along the
// segment at the current zoom, so a zoomed-out map doesn't turn into a text cloud.
export function drawBoundaryLabels(
    ctx: CanvasRenderingContext2D,
    boundaries: (Zone | NoGoLine)[],
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    const sx = mapSize.width * zoom
    const sy = mapSize.height * zoom
    const PAD = 8

    ctx.save()
    ctx.font = '600 12px Arial, sans-serif'
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.lineJoin = 'round'
    ctx.lineWidth = 3
    // Light text with a dark halo stays readable on every floor and zone colour
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)'
    ctx.fillStyle = '#fff'

    for (const b of boundaries) {
        const name = b.name?.trim()
        if (!name || b.vertices.length < 2) continue
        const pts = b.vertices.map(([x, y]) => ({ x: offset.x + x * sx, y: offset.y + y * sy }))
        const textWidth = ctx.measureText(name).width
        let at: { x: number; y: number } | undefined

        if (b.type === 'polygon' && pts.length > 2) {
            const xs = pts.map(p => p.x), ys = pts.map(p => p.y)
            if (Math.max(...xs) - Math.min(...xs) < textWidth + PAD || Math.max(...ys) - Math.min(...ys) < 12 + PAD) continue
            let area = 0, cx = 0, cy = 0
            for (let i = 0; i < pts.length; i++) {
                const a = pts[i], c = pts[(i + 1) % pts.length]
                const cross = a.x * c.y - c.x * a.y
                area += cross
                cx += (a.x + c.x) * cross
                cy += (a.y + c.y) * cross
            }
            at = Math.abs(area) > 1e-6
                ? { x: cx / (3 * area), y: cy / (3 * area) }
                : { x: xs.reduce((s, v) => s + v, 0) / pts.length, y: ys.reduce((s, v) => s + v, 0) / pts.length }
        } else {
            let best = 0
            for (let i = 0; i < pts.length - 1; i++) {
                const len = Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y)
                if (len > best) {
                    best = len
                    at = { x: (pts[i].x + pts[i + 1].x) / 2, y: (pts[i].y + pts[i + 1].y) / 2 - 10 }
                }
            }
            if (best < textWidth + PAD) continue
        }

        if (!at) continue
        ctx.strokeText(name, at.x, at.y)
        ctx.fillText(name, at.x, at.y)
    }
    ctx.restore()
}

/* ---------------- CROSSHAIR ---------------- */

export function drawCrosshair(
    ctx: CanvasRenderingContext2D,
    canvas: HTMLCanvasElement
) {
    const cx = canvas.clientWidth / 2
    const cy = canvas.clientHeight / 2

    ctx.strokeStyle = COLORS.CROSSHAIR
    ctx.lineWidth = 2

    ctx.beginPath()
    ctx.moveTo(cx - DRAWING.CROSSHAIR_SIZE, cy)
    ctx.lineTo(cx + DRAWING.CROSSHAIR_SIZE, cy)
    ctx.stroke()

    ctx.beginPath()
    ctx.moveTo(cx, cy - DRAWING.CROSSHAIR_SIZE)
    ctx.lineTo(cx, cy + DRAWING.CROSSHAIR_SIZE)
    ctx.stroke()

    ctx.fillStyle = COLORS.CROSSHAIR
    ctx.beginPath()
    ctx.arc(cx, cy, DRAWING.CROSSHAIR_CENTER_RADIUS, 0, Math.PI * 2)
    ctx.fill()
}

/* ---------------- BASE (DOCK + ROBOT) ---------------- */

const DOCK_VIEWBOX = { x: -10, y: -18, w: 20, h: 36 }
const DOCK_UNIT_R = 16
const ROBOT_RADIUS_MM = 165

let dockImage: HTMLImageElement | null = null
let dockReady = false
const dockReadyListeners = new Set<() => void>()

function getDockImage(): HTMLImageElement {
    if (!dockImage) {
        dockImage = new Image()
        dockImage.onload = () => {
            dockReady = true
            dockReadyListeners.forEach(fn => fn())
            dockReadyListeners.clear()
        }
        dockImage.src = dockUrl
    }
    return dockImage
}

export function onDockImageReady(fn: () => void) {
    if (dockReady) return
    dockReadyListeners.add(fn)
    getDockImage()
}

export interface BasePose {
    /** Dock centre, normalised to the map grid (0..1 of width / height). */
    x: number
    y: number
    /** Dock heading in degrees (robot's base.dir). 0 = robot faces +X. */
    dir: number
}

export function drawBase(
    ctx: CanvasRenderingContext2D,
    base: BasePose,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
    resolution: number,
) {
    const img = getDockImage()
    if (!dockReady) return

    const cx = offset.x + base.x * mapSize.width * zoom
    const cy = offset.y + base.y * mapSize.height * zoom

    // Robot radius in screen px: (mm / mm-per-cell) cells * px-per-cell.
    const rPx = (ROBOT_RADIUS_MM / (resolution || 40)) * zoom
    const s = rPx / DOCK_UNIT_R

    ctx.save()
    ctx.translate(cx, cy)
    ctx.rotate(base.dir * Math.PI / 180)
    ctx.drawImage(img, DOCK_VIEWBOX.x * s, DOCK_VIEWBOX.y * s, DOCK_VIEWBOX.w * s, DOCK_VIEWBOX.h * s)
    ctx.restore()
}

// Dock of a stored map.
// Gen4: base = [x_mm, y_mm, dir_deg] in the map frame. Gen3: already normalised, without heading.
export function drawMapDock(
    ctx: CanvasRenderingContext2D,
    map: Neato.Gen3.PersistentMap | Neato.Gen4.Floorplan,
    zoom: number,
    offset: { x: number; y: number },
    mapSize: { height: number, width: number },
) {
    const base: unknown = map.base // typed as an object for gen3, but the server sends [x, y]
    if (!Array.isArray(base)) return
    if (!('origin' in map)) {
        drawBase(ctx, { x: base[0], y: base[1], dir: 0 }, zoom, offset, mapSize, 0)
        return
    }
    const NO_BASE = 2147483647
    if (base[0] === NO_BASE || base[1] === NO_BASE) return
    const x = ((base[0] - map.origin[0]) / map.resolution) / map.imgsize[0]
    const y = ((base[1] - map.origin[1]) / map.resolution) / map.imgsize[1]
    drawBase(ctx, { x, y, dir: base[2] ?? 0 }, zoom, offset, mapSize, map.resolution)
}
