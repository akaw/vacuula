import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FiMaximize } from 'react-icons/fi'
import styles from './cleaningMap.module.scss'
import { DRAWING } from './constants'
import { drawBoundaryHighlight, drawBoundaryLabels, drawMapDock, drawNoGoLines, drawZones, onDockImageReady } from './drawingFunctions'
import type { NoGoLine, Zone } from './types'
import { useMap, type ExtraDrawFn } from './useMap'
import { hitTestBoundary } from './utils'
import { usePersistentMap } from '../../loaders/resources'
import type { Neato } from '../../types'

interface CleaningMapProps {
    map: Neato.Gen3.PersistentMap | Neato.Gen4.Floorplan
    boundaries: (NoGoLine | Zone)[]
    zones: Zone[] // the boundaries that can be cleaned; only these react to a tap
    selectedZoneIds: string[]
    onZoneTap: (id: string) => void
}

// Read-only map to choose what to clean. Drawing and editing stay on the map page (MapCanvas).
// TODO: show the live robot position / cleaned area while running, once a robot reports it
export default function CleaningMap({ map, boundaries, zones, selectedZoneIds, onZoneTap }: CleaningMapProps) {
    const { t } = useTranslation()
    const { data: mapData, error: mapError } = usePersistentMap(map.id)

    const [dockReady, setDockReady] = useState(false)
    useEffect(() => { onDockImageReady(() => setDockReady(true)) }, [])

    const extraDraw = useCallback<ExtraDrawFn>((ctx, _canvas, zoom, offset, mapSize) => {
        drawZones(ctx, boundaries.filter((b): b is Zone => b.type === 'polygon'), zoom, offset, mapSize)
        drawNoGoLines(ctx, boundaries.filter((b): b is NoGoLine => b.type === 'polyline'), zoom, offset, mapSize)
        for (const zone of zones) {
            if (selectedZoneIds.includes(zone.id)) drawBoundaryHighlight(ctx, zone, zoom, offset, mapSize)
        }
        drawBoundaryLabels(ctx, zones, zoom, offset, mapSize)
        drawMapDock(ctx, map, zoom, offset, mapSize)
    }, [map, boundaries, zones, selectedZoneIds, dockReady])

    const { canvasRef, mapSize, zoom, offset, isDragging, canvasHandlers, resetView } = useMap({
        mapId: map.id,
        extraDraw,
        redrawKey: extraDraw,
        backgroundToken: '--map-editor-bg'
    })

    // The browser fires click for a tap as well as for a mouse press, but also after
    // panning with the mouse: only a click that ends where it started selects.
    const pressRef = useRef({ x: 0, y: 0 })
    const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
        if (!mapSize) return
        if (Math.hypot(e.clientX - pressRef.current.x, e.clientY - pressRef.current.y) > DRAWING.MIN_MOVEMENT * 2) return
        const rect = e.currentTarget.getBoundingClientRect()
        const id = hitTestBoundary(zones, { x: e.clientX - rect.left, y: e.clientY - rect.top }, { zoom, offset, mapSize })
        if (id) onZoneTap(id)
    }

    return (
        <div className={styles.container}>
            {/* Taps have a keyboard/screen reader equivalent in the zone chips next to the map */}
            <canvas
                ref={canvasRef as React.RefObject<HTMLCanvasElement>}
                className={styles.canvas}
                aria-hidden="true"
                {...canvasHandlers}
                onPointerDown={(e) => { pressRef.current = { x: e.clientX, y: e.clientY } }}
                onClick={onClick}
                style={{ cursor: isDragging ? 'grabbing' : 'pointer' }}
            />
            {!mapData && !!mapError && <div className={styles.error} role="alert">{t('home.mapLoadError')}</div>}
            <button type="button" className={styles.fit} onClick={resetView} title={t('map.fitMap')} aria-label={t('map.fitMap')}>
                <FiMaximize size={18} />
            </button>
        </div>
    )
}
