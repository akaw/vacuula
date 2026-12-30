// Canvas colours, resolved from the --map-* tokens in src/theme/theme.css so the
// map follows the active theme. Values are cached per theme/accent because the
// floor loop reads them once per cell.
const MAP_TOKENS = {
    BACKGROUND: '--map-bg',
    EMPTY: '--map-empty',
    WALL: '--map-wall',
    GRID: '--map-grid',
    POLYGON_FILL: '--map-polygon-fill',
    LINE_COLOR: '--map-line',
    CROSSHAIR: '--map-crosshair',
    IN_PROGRESS: '--map-in-progress',
    // Run overlay (cleaned-area) tone, per theme: hsl saturation %, lightness %
    // and globalAlpha. Read as plain numbers by colorForPathValue / drawMap.
    RUN_SAT: '--map-run-sat',
    RUN_LIGHT: '--map-run-light',
    RUN_OPACITY: '--map-run-opacity',
} as const

type MapColorKey = keyof typeof MAP_TOKENS

let cachedKey = ''
let cachedColors: Record<MapColorKey, string> | null = null

function resolveColors(): Record<MapColorKey, string> {
    const html = document.documentElement
    const key = `${html.getAttribute('data-theme')}|${html.getAttribute('data-accent')}`
    if (cachedColors && key === cachedKey) return cachedColors
    const style = getComputedStyle(html)
    const resolved = {} as Record<MapColorKey, string>
    for (const name of Object.keys(MAP_TOKENS) as MapColorKey[]) {
        resolved[name] = style.getPropertyValue(MAP_TOKENS[name]).trim()
    }
    cachedKey = key
    cachedColors = resolved
    return resolved
}

/** Resolve any --map-* token to a colour usable by the canvas (call once per frame, not per cell). */
export function readMapToken(token: string): string {
    return getComputedStyle(document.documentElement).getPropertyValue(token).trim()
}

export const COLORS: Readonly<Record<MapColorKey, string>> = new Proxy({} as Record<MapColorKey, string>, {
    get: (_target, prop) =>
        typeof prop === 'string' ? resolveColors()[prop as MapColorKey] : undefined,
})

// Drawing constants
export const DRAWING = {
    GRID_LINE_WIDTH: 1,
    POLYGON_LINE_WIDTH_SCALE: 0.15,
    POLYLINE_LINE_WIDTH_SCALE: 0.15,
    IN_PROGRESS_LINE_WIDTH_SCALE: 0.15,
    POINT_RADIUS: 5,
    CROSSHAIR_SIZE: 20,
    CROSSHAIR_CENTER_RADIUS: 4,
    CELL_OVERLAP_OFF: 0.8,
    MIN_LINE_WIDTH: 2,
    CLOSE_THRESHOLD: 0.02, // Normalized distance threshold for polygon closing
    VERTEX_HANDLE_RADIUS: 6, // mouse editing: draggable vertex handle
    MIDPOINT_HANDLE_RADIUS: 4, // mouse editing: edge midpoint, drag or click to insert a vertex
    MIN_EDGE_FOR_MIDPOINT_PX: 40, // shorter edges get no midpoint handle: its grab area would overlap the vertex handles (2 x HANDLE_HIT_PX each side)
    HANDLE_HIT_PX: 9, // grab distance for vertex/midpoint handles
    TOUCH_HANDLE_HIT_PX: 22, // same for a finger: a 44px target
    BOUNDARY_HIT_PX: 8, // click/hover distance to a line or zone outline
    CLOSE_SNAP_PX: 12, // Mouse: clicking within this many screen pixels of the first point closes the polygon
    MIN_ZOOM: 0.5, // low enough to fit a whole map into the strip above the mobile bottom sheet
    MAX_ZOOM: 60,
    WHEEL_ZOOM_SPEED: 0.002, // zoom = exp(-deltaY * speed): ~1.2x per mouse wheel notch
    PINCH_WHEEL_ZOOM_SPEED: 0.01, // trackpad pinch (wheel + ctrlKey) sends small deltas
    WHEEL_LINE_HEIGHT: 16, // px per line for wheel events in DOM_DELTA_LINE mode (Firefox)
    MAX_WHEEL_STEP: 2, // cap the zoom change of a single wheel event
    PINCH_ZOOM_POWER: 0.5,
    MIN_MOVEMENT: 5, // Pixels before considering it a drag vs click
    RUN_OVERLAY_OPACITY: 0.55, // fallback only; the live value is --map-run-opacity (theme.css)
    ZONE_FILL_ALPHA: 0.22, // zone interior: outline colour at this alpha so the floor stays visible
    MIN_PINCH_DISTANCE: 10,
} as const
