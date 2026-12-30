import { useRef, useEffect, useState, useCallback } from 'react'
import styles from './map.module.scss'
import Drawer from '../../components/drawer/drawer'

import Input from '../../components/input/input'
import Button from '../../components/button/button'
import { GEN3_COMMANDS } from '../../http/gen3'
import { Http } from '../../http'
import { Neato, RobotType, type Robot } from '../../types'

import MapCanvas, { type MapCanvasHandle, type MapMode } from './MapCanvas'
import { GEN4_COMMANDS } from '../../http/gen4'
import { useRobot } from '../../context/useRobot'
import { usePersistentMaps } from '../../loaders/resources'
import type { Floorplan } from '../../types/neato/gen4'
import { v4 as uuidv4 } from 'uuid';
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import i18n from '../../i18n'
import { useGetPromotedFloorplan } from '../../utils/floormaps'
import type { NoGoLine, Point, UseState, Zone } from '../../components/map/types'
import { drawZones, drawNoGoLines, drawBase, drawCrosshair, drawInProgressPolyline, drawBoundaryHighlight, drawBoundaryLabels, onDockImageReady } from '../../components/map/drawingFunctions'
import { calcRelevancy, hasCoarsePointer, upsertPreserveOrder } from '../../components/map/utils'
import { normalizeHex, pickUnusedPreset, withAlpha } from '../../components/map/color'
import ColorPicker from '../../components/colorPicker/ColorPicker'
import { isDocked } from '../../components/topbar/robotInfo'
import { fetchGen3MapBoundaries } from '../../loaders/gen3Boundaries'
import { useIsDesktop } from '../../utils/useMediaQuery'
import { setNavGuard } from '../../utils/navGuard'
import { getGen3CleaningMode, getGen3NavigationMode, getGen4CleaningMode, getGen4NavigationMode } from '../../utils/modes'


export default () => {
    const { t } = useTranslation()
    const [boundaries, setBoundaries] = useState<(NoGoLine | Zone)[]>([])
    const [drawerOpen, setDrawerOpen] = useState(true)

    const [editForm, setEditForm] = useState({
        name: '',
        color: '',
        zoneType: BoundaryTypes.NOGO_LINE
    });

    // The edit form + shape as they were when editing started, to detect unsaved changes
    const [editBaseline, setEditBaseline] = useState('')

    const [mapEditform, setMapEditForm] = useState({
        name: '',
        enabled: true
    })

    const [currentLinePoints, setCurrentLinePoints] = useState<Point[]>([])
    const [closedAsPolygon, setClosedAsPolygon] = useState(false)
    const [persistentMap, setPersistentMap] = useState<string>()
    const firstLoad = useRef(true);

    const [mode, setMode] = useState<MapMode>('maps')
    const [returnFromEditMode, SetReturnFromEditMode] = useState<'boundaries' | 'boundary-info'>('boundaries')
    const [activeBoundaryId, setActiveBoundaryId] = useState<string | undefined>(undefined);
    // Boundary under the mouse, on the map or in the list; highlighted on the map
    const [hoveredBoundaryId, setHoveredBoundaryId] = useState<string>()
    // Map point to bring into view (a selected boundary the bottom sheet would cover)
    const [focusRequest, setFocusRequest] = useState<{ point: Point; key: number }>()
    const mapCanvasRef = useRef<MapCanvasHandle>(null)

    const { robot } = useRobot()
    // Desktop: the drawer is a fixed side panel, so it is never "closed to draw"
    const isDesktop = useIsDesktop()
    const skipNextPostRef = useRef(false)

    const { data: persistentMaps, refresh: updatePersistentMaps } = usePersistentMaps()
    const getPromotedFloorplan = useGetPromotedFloorplan()

    // TODO: the dock marker should be moved to the usemap thing 
    const [dockReady, setDockReady] = useState(false)
    useEffect(() => {
        onDockImageReady(() => setDockReady(true))
        updatePersistentMaps(); // get maps when this page is opened
    }, [])

    useEffect(() => {
        if (!persistentMaps) return;
        if (!firstLoad.current) return;
        firstLoad.current = false;

        if (robot.type === RobotType.NeatoGen4) getPromotedFloorplan().then((promoted) => promoted && setPersistentMap(promoted.id))
        else {
            const enabledMaps = (persistentMaps as Neato.Gen3.PersistentMap[]).filter(f => f.enabled)
            if (enabledMaps.length === 1) setPersistentMap(enabledMaps[0].id);
        }
    }, [persistentMaps])

    const extraDraw = useCallback((ctx, canvas, currentZoom, currentOffset, mapSize) => {
        const showBoundaries = mode === 'boundary-edit'
            ? boundaries.filter(b => b.id !== activeBoundaryId)
            : boundaries

        drawZones(ctx, showBoundaries.filter(b => b.type === 'polygon'), currentZoom, currentOffset, mapSize)
        drawNoGoLines(ctx, showBoundaries.filter(b => b.type === 'polyline'), currentZoom, currentOffset, mapSize)

        if (mode === 'boundaries' || mode === 'boundary-info') {
            const highlighted = new Set([hoveredBoundaryId, mode === 'boundary-info' ? activeBoundaryId : undefined])
            for (const b of boundaries) {
                if (highlighted.has(b.id)) drawBoundaryHighlight(ctx, b, currentZoom, currentOffset, mapSize)
            }
        }

        drawBoundaryLabels(ctx, showBoundaries, currentZoom, currentOffset, mapSize)

        // TODO: rework this base drawing, very hacky for quick release...
        const map = persistentMaps?.find(p => p.id === persistentMap)
        const baseData = map?.base
        const NO_BASE = 2147483647
        // Gen4: base = [x_mm, y_mm, dir_deg] in the map frame. Gen3 stores an
        // object without heading; it is drawn unrotated when present.
        if (map && 'origin' in map && Array.isArray(baseData) && baseData[0] !== NO_BASE && baseData[1] !== NO_BASE) {
            const [originX, originY] = map.origin
            const resolution = map.resolution
            const [imgW, imgH] = map.imgsize
            const normX = ((baseData[0] - originX) / resolution) / imgW
            const normY = ((baseData[1] - originY) / resolution) / imgH
            drawBase(ctx, { x: normX, y: normY, dir: baseData[2] ?? 0 }, currentZoom, currentOffset, mapSize, resolution)
        } else if (Array.isArray(baseData) && robot.type === RobotType.NeatoGen3) {
            drawBase(ctx, { x: baseData[0], y: baseData[1], dir: baseData[2] ?? 0 }, currentZoom, currentOffset, mapSize, 0)
        }

        if (mode === 'boundary-edit') {
            if (hasCoarsePointer()) drawCrosshair(ctx, canvas)
            if (closedAsPolygon) {
                drawZones(ctx, [{ vertices: currentLinePoints, name: '', color: editForm.color, type: 'polygon', id: '', enabled: true }], currentZoom, currentOffset, mapSize)
            } else {
                drawInProgressPolyline(ctx, currentLinePoints, currentZoom, currentOffset, mapSize, editForm.color)
            }
        }
    }, [boundaries, activeBoundaryId, hoveredBoundaryId, mode, currentLinePoints, closedAsPolygon, editForm.color, persistentMaps, persistentMap, dockReady])

    // Fetch boundaries when persistentMap changes
    useEffect(() => {
        if (!persistentMap) return
        getMapBoundaries();
        setMode('boundaries')
    }, [persistentMap])

    const updatePersistentMap = (data: { name: string, enabled: boolean }, mapToChange?: string) => {
        const map = mapToChange || persistentMap;
        if (!map) return;
        Http.updatePersistentMap(robot.serial, map, data).finally(() => {
            updatePersistentMaps()
            if (persistentMap) setMode('boundaries')
        })
    }

    const getMapBoundaries = () => {
        if (!persistentMap) return
        skipNextPostRef.current = true
        if (robot.type === RobotType.NeatoGen4) {
            Http.getBoundaries(robot.serial, persistentMap).then(res => setBoundaries(res.data))
        } else {
            // GEN3_COMMANDS.getMapBoundaries(robot.serial, persistentMap).then(res => setBoundaries(res.data.data.boundaries))
            fetchGen3MapBoundaries(robot.serial, persistentMap).then(b => setBoundaries([...b]))
        }
    }

    useEffect(() => {
        if (!persistentMap) return;
        if (skipNextPostRef.current) {
            skipNextPostRef.current = false
            return
        }
        if (robot.type === RobotType.NeatoGen4) {
            Http.postBoundaries(robot.serial, persistentMap, boundaries).then(() => {
                getMapBoundaries();
                const map = persistentMaps?.find(p => p.id === persistentMap)
                // If the map is promoted, promote it again
                if (map && 'promoted' in map && map.promoted) {
                    Http.promoteFloorplan(robot.serial, map.id).then(() => updatePersistentMaps());
                }
            });
            return
        }

        const updatedBoundaries = boundaries.map(boundary =>
            boundary.type === 'polygon'
                ? {
                    ...boundary,
                    relevancy: calcRelevancy(boundary.vertices)
                }
                : boundary
        );
        GEN3_COMMANDS.setMapBoundaries(robot.serial, persistentMap, updatedBoundaries).then(
            // keep the shared cache current, so the home and schedule pages offer the edited zones
            () => fetchGen3MapBoundaries(robot.serial, persistentMap)
                .catch(err => console.error('Failed to refresh boundaries', err)),
            () => getMapBoundaries()
        );
    }, [boundaries]);

    // mode changes
    useEffect(() => {
        if (mode === 'boundaries') setActiveBoundaryId(undefined)
        // list rows unmount on a mode change without firing mouseleave
        setHoveredBoundaryId(undefined)
        if (mode === 'map-edit') {
            const pmap = persistentMaps?.find(p => p.id === persistentMap)
            if (!pmap) return;
            setMapEditForm({
                name: pmap.name,
                enabled: 'enabled' in pmap ? pmap.enabled : false // TODO: meh fix
            })
        }
        if (mode !== 'boundary-edit') {
            setCurrentLinePoints([])
            setClosedAsPolygon(false)
            return
        }
        const existingBoundary = boundaries.find(b => b.id === activeBoundaryId);
        const form = {
            name: existingBoundary?.name ?? '',
            // New boundary: first preset not used on this map. Existing one with a
            // malformed colour (old un-padded random hex): also fall back to a preset.
            color: normalizeHex(existingBoundary?.color) ?? pickUnusedPreset(boundaries.map(b => b.color)),
            zoneType: existingBoundary?.type === 'polygon' ?
                (existingBoundary?.function === 'cleaning' ?
                    BoundaryTypes.CLEANING_ZONE : BoundaryTypes.NOGO_ZONE
                ) : BoundaryTypes.NOGO_LINE
        }
        const points = existingBoundary?.vertices || []
        const closed = existingBoundary?.type === 'polygon'
        setEditForm(form);
        setCurrentLinePoints(points)
        setClosedAsPolygon(closed)
        setEditBaseline(editSnapshot(form, points, closed))
    }, [mode])

    const isDirty = mode === 'boundary-edit' && editSnapshot(editForm, currentLinePoints, closedAsPolygon) !== editBaseline

    // Unsaved boundary edits: ask before leaving through the navbar, or reloading/closing the tab
    useEffect(() => {
        if (!isDirty) return
        setNavGuard(t('map.unsavedChanges'))
        const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault()
        window.addEventListener('beforeunload', onBeforeUnload)
        return () => {
            setNavGuard(null)
            window.removeEventListener('beforeunload', onBeforeUnload)
        }
    }, [isDirty, t])

    const saveEditBoundary = () => {
        setMode(returnFromEditMode);
        const id = activeBoundaryId ?? uuidv4();
        const updated = {
            id,
            name: editForm.name,
            color: editForm.color,
            function: closedAsPolygon ? ((robot.type !== RobotType.NeatoGen4 || editForm.zoneType === BoundaryTypes.CLEANING_ZONE) ? 'cleaning' as const : 'nogo' as const) : 'nogo' as const,
            type: closedAsPolygon ? 'polygon' as const : 'polyline' as const,
            vertices: currentLinePoints,
            enabled: true
        };
        setBoundaries(prev => upsertPreserveOrder(prev, updated));
    };

    const updateForm = <T extends object>(update: UseState<T>, patch: Partial<T>) => {
        update(prev => ({ ...prev, ...patch }))
    }

    const toggleNoGo = (item: NoGoLine | Zone) => {
        setBoundaries(prev => upsertPreserveOrder(prev, { ...item, enabled: !item.enabled }));
    };

    const deleteBoundary = (id: string) => {
        const name = boundaries.find(b => b.id === id)?.name ?? ''
        if (!window.confirm(t('map.confirmDeleteBoundary', { name }))) return
        setBoundaries(prev => prev.filter(boundary => boundary.id !== id));
        setMode('boundaries')
    };

    const openInfo = (id: string) => {
        setMode('boundary-info')
        setActiveBoundaryId(id)
        const b = boundaries.find(b => b.id === id)
        if (b?.vertices.length) setFocusRequest({ point: calcRelevancy(b.vertices), key: Date.now() })
    }

    // Click/tap on the map: a boundary opens its details, empty map closes them again
    const selectBoundary = (id: string | undefined) => {
        if (id) {
            openInfo(id)
            setDrawerOpen(true)
        } else if (mode === 'boundary-info') {
            setMode('boundaries')
        }
    }

    const openEdit = (id: string) => {
        if (mode !== 'boundaries' && mode !== 'boundary-info') return;
        SetReturnFromEditMode(mode)
        setMode('boundary-edit')
        setActiveBoundaryId(id)
    }

    const handleBackBtn = () => {
        if (mode === 'boundaries') {
            setPersistentMap(undefined);
            setMode('maps')
        } else if (mode === 'map-edit' || mode === 'boundary-info') {
            setMode('boundaries')
        }
    }

    const getTitle = () => {
        switch (mode) {
            case 'maps': return t('map.maps')
            case 'boundaries':
            case 'map-edit':
                return t('map.mapTitle', { name: persistentMaps?.find(p => p.id === persistentMap)?.name ?? '' })
            case 'boundary-info': {
                const b = boundaries.find(b => b.id === activeBoundaryId)
                return (b?.name || (b && boundaryTypeLabel(b, t))) ?? ' '
            }
            case 'boundary-edit':
                if (!drawerOpen && !isDesktop) return t('map.dragUpToFinish')
                return boundaries.some(b => b.id === activeBoundaryId) ? t('map.editBoundary') : t('map.newBoundary')
        }
    }

    const drawerPercent = mode === 'boundary-edit' ? 60 : mode === 'boundary-info' ? 45 : 70

    // Esc while editing: same as Cancel (asks first when there are unsaved changes)
    const cancelEdit = () => {
        if (isDirty && !window.confirm(t('map.unsavedChanges'))) return
        setMode(returnFromEditMode)
    }
    useEffect(() => {
        if (mode !== 'boundary-edit') return
        const onKeyDown = (e: KeyboardEvent) => {
            const target = e.target as HTMLElement | null
            if (e.key !== 'Escape' || (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
            e.preventDefault()
            cancelEdit()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [mode, isDirty, returnFromEditMode])

    // TODO: user should be able to customize what modes etc
    const cleanZone = async (zone: Zone) => {
        if (!persistentMap) return
        if (robot.type === RobotType.NeatoGen3) {
            GEN3_COMMANDS.startCleaningZone(robot.serial, persistentMap, zone.id, getGen3CleaningMode(), getGen3NavigationMode())
            return;
        }
        const promotedFloorplan = await getPromotedFloorplan();
        if (!promotedFloorplan) return // TODO: ERROR (will do when i do gen3)
        GEN4_COMMANDS.startCleaning(robot.serial, getGen4CleaningMode(), getGen4NavigationMode(), promotedFloorplan.id, true, [zone.id])
    }

    return (
        <div className={styles.container}>
            <div className={styles.canvasArea}>
                {persistentMap ? (
                    <MapCanvas
                        mapId={persistentMap}
                        mode={mode}
                        extraDraw={extraDraw}
                        redrawKey={extraDraw}
                        currentLinePoints={currentLinePoints}
                        setCurrentLinePoints={setCurrentLinePoints}
                        closedAsPolygon={closedAsPolygon}
                        setClosedAsPolygon={setClosedAsPolygon}
                        setDrawerOpen={setDrawerOpen}
                        boundaries={boundaries}
                        hoveredBoundaryId={hoveredBoundaryId}
                        onHoverBoundary={setHoveredBoundaryId}
                        onSelectBoundary={selectBoundary}
                        onEditBoundary={openEdit}
                        drawColor={editForm.color}
                        focus={focusRequest}
                        obscuredBottom={!isDesktop && drawerOpen ? window.innerHeight * drawerPercent / 100 : 0}
                        handleRef={mapCanvasRef}
                    />
                ) : (
                    <canvas className={styles.canvas} />
                )}

                {mode === 'maps' && (
                    <div className={styles.selectMap}>
                        <span>{t('map.selectMap')}</span>
                    </div>
                )}
            </div>

            <Drawer
                open={drawerOpen}
                handle={true}
                panelOnDesktop={true}
                showBackButton={['map-edit', 'boundaries', 'boundary-info'].includes(mode)}
                onBackButtonClick={handleBackBtn}
                onOpenChange={setDrawerOpen}
                openHeightPercent={drawerPercent}
                title={getTitle()}
            >
                {mode === 'maps' && (
                    <div className={styles.featureList}>
                        {persistentMaps?.map((item, i) => (
                            <div key={i} className={styles.item} onClick={() => setPersistentMap(item.id)}>
                                <div className={styles.info}>
                                    <span>{item.name}</span>
                                    <span className={styles.type}>{new Date('created_at' in item ? item.created_at : item.id).toLocaleString()}</span>
                                </div>
                                {'enabled' in item ? (
                                    <Input type="switch" skipSection={true} value={item.enabled} onChange={() => {
                                        updatePersistentMap({ name: item.name, enabled: !item.enabled }, item.id);
                                    }} />
                                ) : (
                                    <PromoteDemoteBtn robot={robot} map={item} onSuccess={updatePersistentMaps} />
                                )}
                            </div>
                        ))}
                        {persistentMaps?.length === 0 && (
                            <>
                                <span style={{ textAlign: 'center' }}>{t('map.noMaps')}</span>
                                {robot.type === RobotType.NeatoGen4 && (
                                    <span style={{ textAlign: 'center' }}>{t('map.gen4SelectMapGuide')}</span>
                                )}
                            </>
                        )}
                        <hr style={{ width: '90%' }} />
                        <div className={`${styles.item} ${styles.actionItem} ${isDocked(robot) ? '' : styles.disabled}`} onClick={() => robot.type === RobotType.NeatoGen4
                            ? GEN4_COMMANDS.startCleaning(robot.serial, getGen4CleaningMode(), getGen4NavigationMode())
                            : GEN3_COMMANDS.startPersistentMapExploration(robot.serial)}>
                            <div className={styles.info}>
                                <span>{t('map.newMap')}</span>
                                <span className={styles.type}>{isDocked(robot) ? t('map.exploreNewMap') : t('map.cannotExploreNewMap')}</span>
                            </div>
                        </div>
                    </div>
                )}

                {mode === 'map-edit' && mapEditform && persistentMap && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                        <Input
                            type="text"
                            label={t('common.name')}
                            value={mapEditform.name}
                            onChange={(name) => updateForm(setMapEditForm, { name })} />
                        {robot.type === RobotType.NeatoGen3 && (
                            <Input type="switch" label={t('common.enabled')} value={mapEditform.enabled} onChange={(enabled) => updateForm(setMapEditForm, { enabled })} />
                        )}
                        <Button text={t('common.save')} style='primary' onClick={() => {
                            updatePersistentMap(mapEditform);
                        }} />
                        {robot.type === RobotType.NeatoGen4 &&
                            (persistentMaps?.find(p => p.id === persistentMap) as Floorplan)?.in_maps_list &&
                            !(persistentMaps?.find(p => p.id === persistentMap) as Floorplan)?.promoted && (
                                <div style={{ padding: '1rem 0' }}>
                                    <Button text={t('map.stopUsingAsFloormap')} style='fail' onClick={() =>
                                        Http.postUnuseMapAsFloorPlan(robot.serial, persistentMap).then(() => {
                                            setMode('maps')
                                            updatePersistentMaps()
                                        })} />
                                </div>
                            )}

                        {robot.type === RobotType.NeatoGen3 && (
                            <div style={{ padding: '1rem 0' }}>
                                <Button text={t('common.delete')} style='fail' onClick={() => {
                                    const name = persistentMaps?.find(p => p.id === persistentMap)?.name ?? ''
                                    if (!window.confirm(t('map.confirmDeleteMap', { name }))) return
                                    Http.deleteFloorplan(robot.serial, persistentMap).then(updatePersistentMaps).then(() => setMode('maps'))
                                }} />
                            </div>
                        )}
                    </div>
                )}

                {mode === 'boundary-edit' && (
                    <EditBoundaryDetails
                        currentLinePoints={currentLinePoints}
                        closedAsPolygon={closedAsPolygon}
                        setDrawerOpen={setDrawerOpen}
                        save={saveEditBoundary}
                        name={editForm.name}
                        color={editForm.color}
                        zoneType={editForm.zoneType}
                        setName={(name) => updateForm(setEditForm, { name })}
                        setColor={(color) => updateForm(setEditForm, { color })}
                        setZoneType={(zoneType) => updateForm(setEditForm, { zoneType })}
                        cancel={cancelEdit}
                        setClosedAsPolygon={(closed) => mapCanvasRef.current ? mapCanvasRef.current.setClosed(closed) : setClosedAsPolygon(closed)}
                        supportsZoneType={robot.type === RobotType.NeatoGen4}
                        isDesktop={isDesktop}
                    />
                )}

                {mode === 'boundary-info' && activeBoundaryId && (
                    <BoundaryDetails
                        map={persistentMaps?.find(p => p.id === persistentMap)}
                        boundary={boundaries.find(b => b.id === activeBoundaryId)!}
                        docked={isDocked(robot)}
                        deleteBoundary={deleteBoundary}
                        toggleEnabled={toggleNoGo}
                        isDesktop={isDesktop}
                        editBoundary={() => {
                            setMode('boundary-edit');
                            SetReturnFromEditMode(mode)
                        }}
                        onCleanZone={(zone) => cleanZone(zone)}
                    />
                )}

                {mode === 'boundaries' && (
                    <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end' }}>
                            {robot.type === RobotType.NeatoGen4 ? (
                                <PromoteDemoteBtn robot={robot} map={persistentMaps?.find(p => p.id === persistentMap) as Floorplan} onSuccess={updatePersistentMaps} />
                            ) : (
                                <span>{(persistentMaps?.find(p => p.id === persistentMap) as Neato.Gen3.PersistentMap)?.enabled ? t('common.enabled') : t('common.disabled')}</span>
                            )}

                            <Button text={t('map.editMapDetails')} style='secondary' onClick={() => setMode('map-edit')} />
                        </div>
                        <div className={styles.buttonContainer}>
                            <Button text={t('map.addFeature')} style='primary' onClick={() => openEdit(uuidv4())} />
                        </div>
                        {!isDocked(robot) && boundaries.some(b => b.type === 'polygon' && ('function' in b ? b.function === 'cleaning' : true)) && (
                            <div className={styles.listHint}>{t('map.cleanZoneNeedsDock')}</div>
                        )}

                        <div className={styles.featureList}>
                            {boundaries.map((item, i) => (
                                <div key={i} className={`${styles.item} ${hoveredBoundaryId === item.id ? styles.hovered : ''}`} style={{ background: withAlpha(item.color, 0.13) }} onClick={() => openInfo(item.id)}
                                    onMouseEnter={() => setHoveredBoundaryId(item.id)} onMouseLeave={() => setHoveredBoundaryId(undefined)}>
                                    <div className={styles.info}>
                                        <span>{item.name}</span>
                                        <span className={styles.type} style={{ color: normalizeHex(item.color) ?? undefined }}>
                                            {boundaryTypeLabel(item, t)}
                                        </span>
                                    </div>
                                    {('promoted' in (persistentMaps?.find(p => p.id === persistentMap) as Floorplan) ? (persistentMaps?.find(p => p.id === persistentMap) as Floorplan).promoted : true) && (
                                        <>
                                            {(item.type === 'polyline' || item.function === 'nogo') && (<Input type="switch" skipSection={true} value={item.enabled} onChange={() => toggleNoGo(item)} />)}
                                            {item.type === 'polygon' && ('function' in item ? item.function === 'cleaning' : true) && (<Button style='secondary' disabled={!isDocked(robot)} text={t('map.cleanZone')} onClick={() => cleanZone(item)} />)}
                                        </>
                                    )}
                                </div>
                            ))}
                        </div>

                    </div>
                )}
                {robot.type === RobotType.NeatoGen4 && ['boundaries', 'maps'].includes(mode) && (
                    <span style={{ width: '90%', display: 'flex', margin: 'auto auto 0 auto', paddingTop: '1rem', opacity: 0.5, textAlign: 'center', fontSize: '1.3rem' }}>
                        {t('map.gen4UpdateBugHint')}
                    </span>
                )}
            </Drawer>
        </div>
    )
}

interface BoundaryDetailsProps {
    map?: Floorplan | Neato.Gen3.PersistentMap
    boundary: NoGoLine | Zone
    docked: boolean
    isDesktop: boolean
    editBoundary: (id: string) => void
    deleteBoundary: (id: string) => void
    toggleEnabled: (boundary: NoGoLine | Zone) => void
    onCleanZone: (boundary: Zone) => void
}

// Details of one boundary; its name is the panel title. Actions sit right below the
// details instead of at the bottom of the panel.
const BoundaryDetails = (props: BoundaryDetailsProps) => {
    const { t } = useTranslation()
    const b = props.boundary
    // Gen4: boundaries only take effect (and can be toggled/cleaned) on the promoted map
    const isActiveMap = props.map && 'promoted' in props.map ? props.map.promoted : true
    const isNoGo = b.type === 'polyline' || b.function === 'nogo'
    const isCleaningZone = b.type === 'polygon' && ('function' in b ? b.function === 'cleaning' : true)

    return (
        <div className={styles.boundaryDetails}>
            <div className={styles.detailCard} style={{ background: withAlpha(b.color, 0.13) }}>
                <div className={styles.detailRow}>
                    <span className={styles.colorDot} style={{ background: normalizeHex(b.color) ?? undefined }} />
                    <span>{boundaryTypeLabel(b, t)}</span>
                </div>
                {isActiveMap && isNoGo && (
                    <div className={styles.detailRow}>
                        <span>{t('common.enabled')}</span>
                        <Input type="switch" skipSection={true} value={b.enabled} onChange={() => props.toggleEnabled(b)} />
                    </div>
                )}
            </div>

            {isActiveMap && isCleaningZone && (
                <div>
                    <Button style='primary' disabled={!props.docked} text={t('map.cleanZone')} onClick={() => props.onCleanZone(b as Zone)} />
                    {!props.docked && <div className={styles.detailHint}>{t('map.cleanZoneNeedsDock')}</div>}
                </div>
            )}

            <div className={styles.zoneActions}>
                {/* TODO: add a scheduiling feature here in the future */}
                <Button text={t('common.edit')} style='secondary' onClick={() => props.editBoundary(b.id)} />
                <Button text={t('common.delete')} style='fail' onClick={() => props.deleteBoundary(b.id)} />
            </div>

            {props.isDesktop && <div className={styles.detailHint}>{t('map.dblClickToEdit')}</div>}
        </div>
    )
}

const boundaryTypeLabel = (b: NoGoLine | Zone, t: TFunction) =>
    b.type === 'polygon'
        ? 'function' in b ? (b.function === 'cleaning' ? t('map.cleaningZone') : t('map.noGoZone')) : t('map.zone')
        : t('map.noGoLine')

// Form + shape as one string, to compare against the state when editing started
const editSnapshot = (form: { name: string, color: string, zoneType: BoundaryTypes }, points: Point[], closed: boolean) =>
    JSON.stringify([form.name, form.color, form.zoneType, points, closed])

enum BoundaryTypes {
    NOGO_LINE = 'nogo-line',
    NOGO_ZONE = 'nogo-zone',
    CLEANING_ZONE = 'cleaning-zone',
}

interface EditBoundaryDetailsProps {
    currentLinePoints: Point[]
    closedAsPolygon: boolean
    name: string,
    setName: (name: string) => void;
    color: string,
    setColor: (color: string) => void;
    zoneType: BoundaryTypes;
    setZoneType: (zoneType: BoundaryTypes) => void;
    save: () => void
    cancel: () => void
    setDrawerOpen: (open: boolean) => void;
    setClosedAsPolygon: (closed: boolean) => void
    supportsZoneType: boolean
    isDesktop: boolean
}

const EditBoundaryDetails = (props: EditBoundaryDetailsProps) => {
    const { t } = useTranslation()
    // Why Save is disabled, shown next to it (a line needs 2 points; closing already needs 3)
    const saveBlocker = props.currentLinePoints.length < 2 ? t('map.saveNeedsPoints')
        : !props.name.trim() ? t('map.saveNeedsName')
        : undefined
    return (
        <div className={styles.editBoundaryDetails}>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <Input
                    type="text"
                    label={t('common.name')}
                    value={props.name}
                    onChange={(value) => props.setName(value)} />

                {props.currentLinePoints.length > 1 ? (
                    // Line or zone is a choice here, not only a result of closing the shape
                    // on the map: picking a zone type closes it, "no-go line" opens it again.
                    <Input
                        type="select"
                        label={t('common.type')}
                        options={[
                            { value: BoundaryTypes.NOGO_LINE, label: t('map.noGoLine') },
                            ...(props.supportsZoneType
                                ? [{ value: BoundaryTypes.CLEANING_ZONE, label: t('map.cleaningZone') }, { value: BoundaryTypes.NOGO_ZONE, label: t('map.noGoZone') }]
                                : [{ value: BoundaryTypes.CLEANING_ZONE, label: t('map.zone') }])
                        ]}
                        value={!props.closedAsPolygon ? BoundaryTypes.NOGO_LINE
                            // saveEditBoundary stores every Gen4 zone that isn't explicitly a cleaning zone as no-go
                            : !props.supportsZoneType || props.zoneType === BoundaryTypes.CLEANING_ZONE ? BoundaryTypes.CLEANING_ZONE : BoundaryTypes.NOGO_ZONE}
                        onChange={(type) => {
                            if (type === BoundaryTypes.NOGO_LINE) {
                                props.setClosedAsPolygon(false)
                                return
                            }
                            if (props.currentLinePoints.length < 3) return
                            props.setClosedAsPolygon(true)
                            if (props.supportsZoneType) props.setZoneType(type)
                        }}
                        extraInfo={props.closedAsPolygon ? undefined
                            : props.currentLinePoints.length < 3 ? t('map.typeHintNeedPoints') : t('map.typeHintLine')}
                    />
                ) : (
                    // Desktop: the map stays visible next to the panel, so there is no
                    // drawer to close; the user just clicks on the map.
                    <Input
                        type="custom"
                        label={t('common.type')}
                        extraInfo={props.isDesktop ? t('map.drawHintMouse') : t('map.drawHint')}>
                        {!props.isDesktop && <Button text={t('map.drawBoundary')} style='primary' onClick={() => props.setDrawerOpen(false)} />}
                    </Input>
                )}

                <Input type="custom" label={t('map.color')}>
                    <ColorPicker value={props.color} onChange={props.setColor} />
                </Input>
            </div>


            <div>
                {saveBlocker && <div className={styles.saveBlocker}>{saveBlocker}</div>}
                <div className={styles.editBoundaryActionButtons}>
                    <Button text={t('common.cancel')} style='secondary' onClick={() => props.cancel()} />
                    <Button text={t('common.save')} style='primary' disabled={!!saveBlocker} onClick={() => props.save()} />
                </div>
            </div>
        </div>
    )
}

interface PromoteDemoteBtnProps {
    robot: Robot,
    map: Floorplan
    onSuccess: () => void
}
const PromoteDemoteBtn = ({ robot, map, onSuccess }: PromoteDemoteBtnProps) => {
    const { t } = useTranslation()
    return <Button text={map.promoted ? t('map.demote') : t('map.promote')} onClick={() => {
        if (map.promoted) Http.deleteFloorplan(robot.serial, map.id).finally(() => onSuccess())
        else Http.promoteFloorplan(robot.serial, map.id).finally(() => onSuccess());
    }} style={map.promoted ? 'fail' : 'success'} />
}
