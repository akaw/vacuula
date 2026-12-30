import { GEN3_COMMANDS } from '../../http/gen3'
import type { Neato } from '../../types'
import type { NoGoLine, Point, Zone } from './types'
import { DRAWING } from './constants'

// RLE Decode helper
export function decodeRLE(rle: Array<any>) {
    const output: number[] = []
    for (const [value, count] of rle) {
        for (let i = 0; i < count; i++) {
            output.push(value)
        }
    }
    return output
}

// Touch helpers
export function getTouchDistance(t1: React.Touch, t2: React.Touch) {
    const dx = t1.clientX - t2.clientX
    const dy = t1.clientY - t2.clientY
    return Math.sqrt(dx * dx + dy * dy)
}

export function getTouchAngle(t1: React.Touch, t2: React.Touch) {
    const dx = t2.clientX - t1.clientX
    const dy = t2.clientY - t1.clientY
    return Math.atan2(dy, dx)
}

// Coordinate conversion
export function getWorldCoords(screenX: number, screenY: number, offset: { x: number; y: number }, zoom: number, mapSize: { height: number, width: number }): Point {
    return [
        ((screenX - offset.x) / zoom) / mapSize.width, // x
        ((screenY - offset.y) / zoom) / mapSize.height // y
    ]
}

export function getCrosshairWorldCoords(canvasRef: React.RefObject<HTMLCanvasElement>, offset: { x: number; y: number }, zoom: number, mapSize: { height: number, width: number }): Point {
    const canvas = canvasRef.current
    if (!canvas) return [0, 0]
    // Center of the canvas in CSS pixels (canvas.width is scaled by devicePixelRatio)
    const centerX = canvas.clientWidth / 2
    const centerY = canvas.clientHeight / 2
    return getWorldCoords(centerX, centerY, offset, zoom, mapSize)
}

// True when the device has any touch-like input. Mouse-only desktops place points by
// clicking, so the centre crosshair (and the "+" button) only matter with touch.
export function hasCoarsePointer(): boolean {
    return window.matchMedia('(any-pointer: coarse)').matches
}

// True when the device has a mouse/trackpad. Gates the mouse-only vertex handles.
export function hasFinePointer(): boolean {
    return window.matchMedia('(any-pointer: fine)').matches
}

type ScreenPos = { x: number; y: number }
type Viewport = { zoom: number; offset: { x: number; y: number }; mapSize: { width: number; height: number } }

export function toScreen(p: Point, { zoom, offset, mapSize }: Viewport): ScreenPos {
    return { x: offset.x + p[0] * mapSize.width * zoom, y: offset.y + p[1] * mapSize.height * zoom }
}

function distToSegment(p: ScreenPos, a: ScreenPos, b: ScreenPos): number {
    const dx = b.x - a.x
    const dy = b.y - a.y
    const len2 = dx * dx + dy * dy
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
    return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

function pointInPolygon(p: ScreenPos, poly: ScreenPos[]): boolean {
    let inside = false
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const a = poly[i], b = poly[j]
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside
    }
    return inside
}

// Edge midpoints of a boundary being edited: edge i runs from vertex i to i+1
// (and back to 0 when closed). A new vertex for edge i is inserted at index i+1.
export function edgeMidpoints(pts: Point[], closed: boolean): Point[] {
    const edges = closed && pts.length > 2 ? pts.length : pts.length - 1
    const mids: Point[] = []
    for (let i = 0; i < edges; i++) {
        const a = pts[i], b = pts[(i + 1) % pts.length]
        mids.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])
    }
    return mids
}

// Midpoint handles as shown on screen: null for edges too short at the current zoom,
// so the small handle doesn't sit on top of the vertex handles. Indexes match edgeMidpoints.
export function visibleMidpoints(pts: Point[], closed: boolean, vp: Viewport): (Point | null)[] {
    return edgeMidpoints(pts, closed).map((mid, i) => {
        const a = toScreen(pts[i], vp), b = toScreen(pts[(i + 1) % pts.length], vp)
        return Math.hypot(b.x - a.x, b.y - a.y) >= DRAWING.MIN_EDGE_FOR_MIDPOINT_PX ? mid : null
    })
}

export type EditHandle = { kind: 'vertex' | 'midpoint'; index: number }

// Vertex handles win over midpoints; the last vertex wins on overlap (it is drawn on top).
export function hitTestHandle(pts: Point[], closed: boolean, pos: ScreenPos, vp: Viewport): EditHandle | undefined {
    for (let i = pts.length - 1; i >= 0; i--) {
        const s = toScreen(pts[i], vp)
        if (Math.hypot(s.x - pos.x, s.y - pos.y) <= DRAWING.HANDLE_HIT_PX) return { kind: 'vertex', index: i }
    }
    const mids = visibleMidpoints(pts, closed, vp)
    for (let i = 0; i < mids.length; i++) {
        const mid = mids[i]
        if (!mid) continue
        const s = toScreen(mid, vp)
        if (Math.hypot(s.x - pos.x, s.y - pos.y) <= DRAWING.HANDLE_HIT_PX) return { kind: 'midpoint', index: i }
    }
    return undefined
}

// The vertex closest to this screen position, if any is within `radius`.
export function hitTestVertex(pts: Point[], pos: ScreenPos, vp: Viewport, radius: number): number | undefined {
    let nearest: number | undefined
    let best = radius
    pts.forEach((p, i) => {
        const s = toScreen(p, vp)
        const dist = Math.hypot(s.x - pos.x, s.y - pos.y)
        if (dist <= best) {
            best = dist
            nearest = i
        }
    })
    return nearest
}

// Which boundary is at this screen position: lines and zone outlines first (they are
// thin and drawn on top), then zone interiors, topmost (last drawn) first.
export function hitTestBoundary(boundaries: (NoGoLine | Zone)[], pos: ScreenPos, vp: Viewport): string | undefined {
    const ordered = [...boundaries.filter(b => b.type === 'polygon'), ...boundaries.filter(b => b.type === 'polyline')].reverse()
    for (const b of ordered) {
        const pts = b.vertices.map(v => toScreen(v, vp))
        const segments = b.type === 'polygon' ? pts.length : pts.length - 1
        for (let i = 0; i < segments; i++) {
            if (distToSegment(pos, pts[i], pts[(i + 1) % pts.length]) <= DRAWING.BOUNDARY_HIT_PX) return b.id
        }
    }
    for (const b of ordered) {
        if (b.type === 'polygon' && b.vertices.length > 2 && pointInPolygon(pos, b.vertices.map(v => toScreen(v, vp)))) return b.id
    }
    return undefined
}

export function calcRelevancy(vertices: Point[]): Point {
    const x = vertices.reduce((sum, v) => sum + v[0], 0) / vertices.length;
    const y = vertices.reduce((sum, v) => sum + v[1], 0) / vertices.length;
    return [x, y];
}

export const upsertPreserveOrder = <T extends { id: string }>(
    list: T[],
    item: T
): T[] => {
    const index = list.findIndex(b => b.id === item.id);

    if (index === -1) return [...list, item];

    const copy = [...list];
    copy[index] = item;
    return copy;
};

export const CELL_FILTERS = {
    any: (v: number) => v !== 0,
    wallsOnly: (v: number) => v !== 0 && v !== 1,
    freeSpaceOnly: (v: number) => v === 2,
} as const


export function getMapContentBounds(
    cells: number[],
    mapSize: { width: number; height: number }
): { minX: number; minY: number; maxX: number; maxY: number } | null {
    let minX = mapSize.width
    let minY = mapSize.height
    let maxX = -1
    let maxY = -1

    for (let y = 0; y < mapSize.height; y++) {
        const row = y * mapSize.width
        for (let x = 0; x < mapSize.width; x++) {
            // if (cells[row + x] !== 0) {
            if (CELL_FILTERS.freeSpaceOnly(cells[row + x])) {
                if (x < minX) minX = x
                if (x > maxX) maxX = x
                if (y < minY) minY = y
                if (y > maxY) maxY = y
            }
        }
    }

    if (maxX < minX || maxY < minY) return null // no non-empty cells at all

    return { minX, minY, maxX, maxY }
}

export function calcFitZoomAndOffset(
    cells: number[],
    mapSize: { width: number; height: number },
    canvasWidth: number,
    canvasHeight: number,
    minZoom: number,
    maxZoom: number,
    padding = 0.9 // fraction of canvas the content should occupy
): { zoom: number; offset: { x: number; y: number } } | null {
    const bounds = getMapContentBounds(cells, mapSize)
    if (!bounds) return null

    const contentWidth = bounds.maxX - bounds.minX + 1
    const contentHeight = bounds.maxY - bounds.minY + 1

    const zoomX = (canvasWidth * padding) / contentWidth
    const zoomY = (canvasHeight * padding) / contentHeight

    const zoom = Math.max(minZoom, Math.min(maxZoom, Math.min(zoomX, zoomY)))

    const contentCenterX = bounds.minX + contentWidth / 2
    const contentCenterY = bounds.minY + contentHeight / 2

    return {
        zoom,
        offset: {
            x: canvasWidth / 2 - contentCenterX * zoom,
            y: canvasHeight / 2 - contentCenterY * zoom
        }
    }
}

export interface Gen3MapWithZones {
    map: Neato.Gen3.PersistentMap
    boundaries: (NoGoLine | Zone)[]
    zones: Zone[]
}

export async function getAllGen3MapsWithZones(
    serial: string,
    maps: Neato.Gen3.PersistentMap[],
): Promise<Gen3MapWithZones[]> {
    return Promise.all(
        maps.map(async (map) => {
            if (!map.enabled) return { map, boundaries: [], zones: [] };
            try {
                const res = await GEN3_COMMANDS.getMapBoundaries(serial, map.id)
                const boundaries: (NoGoLine | Zone)[] = (res.data.data.boundaries ?? [])
                return {
                    map,
                    boundaries,
                    zones: boundaries.filter((b): b is Zone => b.type === 'polygon'),
                }
            } catch (err) {
                console.error(`Failed to fetch boundaries for map ${map.id}`, err)
                return { map, boundaries: [], zones: [] }
            }
        }),
    )
}
