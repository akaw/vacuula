import styles from './home.module.scss'
import { useMascot } from '../../mascot'
import { MdAutoAwesome, MdCleaningServices, MdError, MdMotionPhotosAuto, MdOutlineHealthAndSafety, MdWarning } from 'react-icons/md'
import { IoMdPause, IoMdPlay } from 'react-icons/io'
import { TbAdjustments, TbLeaf, TbHome } from 'react-icons/tb'
import { FaBell, FaFan, FaStop } from 'react-icons/fa'
import { HiMap } from "react-icons/hi2";
import { CleaningCategory, CleaningMode, CleaningNavigationMode } from '../../types/neato/gen3/state'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router'
import { isAxiosError } from 'axios'
import Drawer from '../../components/drawer/drawer'
import { FaGaugeHigh, FaHouse } from 'react-icons/fa6'
import { BiTargetLock } from "react-icons/bi";
import { useApp } from '../../context/useApp'
import TimeAgo from 'react-timeago'
import { GEN3_COMMANDS } from '../../http/gen3'
import Input from '../../components/input/input'
import { Neato, RobotType } from '../../types'
import { GEN4_COMMANDS } from '../../http/gen4'
import { useRobot } from '../../context/useRobot'
import { getRobotStateKey } from '../../utils/state'
import { useTranslation } from 'react-i18next'
import { useTimeAgoFormatter } from '../../i18n/timeago'
import { useUnits } from '../../units'
import { Http } from '../../http'
import type { NoGoLine, Zone } from '../../components/map/types'
import { usePersistentMaps } from '../../loaders/resources'
import CleaningMap from '../../components/map/CleaningMap'
import { useGen3Boundaries } from '../../loaders/gen3Boundaries'
import { isDocked, isGen4D10 } from '../../components/topbar/robotInfo'
import { getCleaningCategory, saveCleaningCategory, getGen3CleaningMode, getGen3NavigationMode, getGen4CleaningMode, getGen4NavigationMode } from '../../utils/modes'


interface AlertCardProps {
    type?: ('error' | 'warning') | Neato.Gen4.ErrorSeverity
    icon: React.ReactNode
    title: string
    sub?: string
    message?: string // shown as is, unlike `sub` which is a robot error code
    action?: string
    onClick?: () => void
    robotType: RobotType
}
function AlertCard({ type = 'error', icon, title, sub, message, action, onClick, robotType }: AlertCardProps) {
    const { t } = useTranslation()
    return (
        <div className={`${styles.alertCard} ${styles[type]}`}>
            <div className={styles.alertIconWrap}>
                {icon}
            </div>
            <div className={styles.alertText}>
                <div className={styles.alertTitle}>{title}</div>
                {/* Unclear of what the type should be, so as any ok */}
                {sub && <div className={styles.alertSub}>{t(`robotErrorCode.${robotType}.${sub}` as any)}</div>}
                {message && <div className={styles.alertSub}>{message}</div>}
            </div>
            {action && <button className={styles.alertAction} onClick={onClick}>{action}</button>}
        </div>
    )
}

function Gen4AlertCards({ errors }: { errors: Neato.Gen4.Error[] }) {
    const { t } = useTranslation()
    return (
        <>
            {errors.map((error, i) =>
                <AlertCard
                    key={i}
                    type={error.severity}
                    icon={<MdError size={17} />}
                    // TODO: how to type this in a nice way ?
                    title={t('home.error.' + error.severity as any)}
                    sub={error.code}
                    robotType={RobotType.NeatoGen4}
                />
            )}
        </>
    )
}

function CtrlBtn({ icon, label, selection, disabled, onClick }: { icon: React.ReactNode, label?: string, selection: string, disabled?: boolean, onClick?: () => void }) {
    return (
        <button className={`${styles.ctrlBtn} ${disabled ? styles.disabled : ''}`} onClick={onClick} aria-label={selection} disabled={disabled}>
            {icon}
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <span className={styles.ctrlLabel}>{label}</span>
                <span className={styles.ctrlSelection}>{selection}</span>
            </div>
        </button>
    )
}

function Chip({ label, active, onClick }: { label: string, active: boolean, onClick: () => void }) {
    return (
        <button type="button" className={`${styles.chip} ${active ? styles.activeChip : ''}`} aria-pressed={active} onClick={onClick}>
            {label}
        </button>
    )
}

// Stable references, so the map isn't redrawn on every render
const NO_BOUNDARIES: (NoGoLine | Zone)[] = []
const NO_SELECTION: string[] = []

// How long the "locate" bell icon keeps animating. The Neato Gen4 firmware
// queues the find-me sound 5 times back-to-back (2.46 s file + <=0.1 s polling
// between repeats), so 5 x 2.5 s. Must match `.bellIcon` in home.module.scss
// (animation duration x iteration count) or the class is removed mid-swing.
const BELL_MS = 5 * 2500;

// ── Page ──────────────────────────────────────────────────────────────────────
export default function Home() {
    const { lastHeartbeat, getGen3State } = useApp()
    const { robot } = useRobot();
    const { t } = useTranslation()
    const timeAgoFormatter = useTimeAgoFormatter()
    const { formatLength } = useUnits()
    const { mascot } = useMascot()
    const [categoryDrawerOpen, setCategoryDrawerOpen] = useState(false)

    // TODO: make functions of this to fetch easily etc
    const [gen3__cleaningMode, gen3__setCleaningMode] = useState<CleaningMode>(getGen3CleaningMode())
    const [gen3__navigationMode, gen3__setNavigationMode] = useState<CleaningNavigationMode>(getGen3NavigationMode())

    const [gen4__cleaningMode, gen4__setCleaningMode] = useState<Neato.Gen4.CleaningMode>(getGen4CleaningMode())
    const [gen4__navigationMode, gen4__setNavigationMode] = useState<Neato.Gen4.CleaningNavigationMode>(getGen4NavigationMode())

    useEffect(() => {
        localStorage.setItem('vacuula.gen3.cleaningMode', gen3__cleaningMode.toString())
        localStorage.setItem('vacuula.gen3.navigationMode', gen3__navigationMode.toString())
        localStorage.setItem('vacuula.gen4.cleaningMode', gen4__cleaningMode.toString())
        localStorage.setItem('vacuula.gen4.navigationMode', gen4__navigationMode.toString())
    }, [gen3__cleaningMode, gen3__navigationMode, gen4__cleaningMode, gen4__navigationMode])

    const [spotHeight, setSpotHeight] = useState(200)
    const [spotWidth, setSpotWidth] = useState(200)
    const [bellAnimating, setBellAnimating] = useState(false)

    const { data: persistentMaps, error: persistentMapsError } = usePersistentMaps()
    // The maps the robot cleans by: gen3 all enabled ones, gen4 only the promoted one
    const activeMaps = (persistentMaps ?? []).filter(m => 'promoted' in m ? m.promoted : m.enabled)
    const hasActiveMap = activeMaps.length > 0
    const [chosenMapId, setChosenMapId] = useState<string>()
    const activeMap = activeMaps.find(m => m.id === chosenMapId) ?? activeMaps[0]

    // TODO: gen2 (BotVac Connected) once supported: check which of map, house and spot it offers.
    // Without a choice by the user: clean by map, or the whole house for robots without a map.
    // Once chosen, the mode never changes on its own: house ignores the no-go lines, so
    // falling back to it must be the user's decision.
    const [chosenCategory, setChosenCategory] = useState(getCleaningCategory(robot.serial))
    const gen3__cleaningCategory = chosenCategory
        ?? (persistentMaps && !hasActiveMap ? CleaningCategory.HOUSE : CleaningCategory.MAP)
    const gen3__setCleaningCategory = (category: CleaningCategory) => {
        setChosenCategory(category)
        saveCleaningCategory(robot.serial, category)
    }

    // Why the selected mode can't start right now
    const startBlockedHint = gen3__cleaningCategory !== CleaningCategory.MAP ? undefined
        : !persistentMaps ? (persistentMapsError ? t('home.mapsLoadError') : t('home.mapsLoading'))
        : !hasActiveMap ? t('home.noActiveMap')
        : !isDocked(robot) ? t('home.mapModeHint')
        : undefined
    const canStart = robot.availableCommands.start && !startBlockedHint

    const [startError, setStartError] = useState<{ detail?: string }>()

    const [gen4__boundaries, gen4__setBoundaries] = useState<(NoGoLine | Zone)[]>(NO_BOUNDARIES)
    useEffect(() => {
        if (robot.type !== RobotType.NeatoGen4 || !activeMap) return
        Http.getBoundaries(robot.serial, activeMap.id).then(res => gen4__setBoundaries(res.data))
    }, [robot.serial, robot.type, activeMap])

    const gen3__boundaries = useGen3Boundaries()
    const boundaries = robot.type === RobotType.NeatoGen4
        ? gen4__boundaries
        : gen3__boundaries?.[activeMap?.id] ?? NO_BOUNDARIES
    const zones = useMemo(() => boundaries.filter((b): b is Zone =>
        b.type === 'polygon' && !('function' in b && b.function === 'nogo')), [boundaries])

    // Ids of zones on the active map; none = clean the whole map
    const [selectedZones, setSelectedZones] = useState<string[]>([])
    const toggleZone = (id: string) => {
        // Picking a zone is a choice for map cleaning, also when coming from house or spot mode
        const current = gen3__cleaningCategory === CleaningCategory.MAP ? selectedZones : []
        gen3__setCleaningCategory(CleaningCategory.MAP)
        if (current.includes(id)) setSelectedZones(current.filter(z => z !== id))
        // TODO: gen3 multi-zone. `startCleaningZones` (boundaryIds) is unverified, check it on
        // D3-D7. Until then a tap replaces the selection on gen3.
        else setSelectedZones(robot.type === RobotType.NeatoGen4 ? [...current, id] : [id])
    }
    const selectWholeMap = () => {
        gen3__setCleaningCategory(CleaningCategory.MAP)
        setSelectedZones([])
    }
    const [nogoEnabled, setNogoEnabled] = useState<boolean>(true)

    // Says in words what Play will do
    const zoneNames = zones.filter(z => selectedZones.includes(z.id)).map(z => z.name || 'Zone').join(', ')
    const startLabel = gen3__cleaningCategory === CleaningCategory.HOUSE ? t('home.startHouse')
        : gen3__cleaningCategory === CleaningCategory.SPOT ? t('home.startSpot')
        : selectedZones.length > 0 ? t('home.startZones', { zones: zoneNames }) : t('home.startWholeMap')

    const sendStartCommand = () => {
        if (robot.type === RobotType.NeatoGen3) {
            if (gen3__cleaningCategory === CleaningCategory.SPOT) {
                return GEN3_COMMANDS.startCleaningSpot(robot.serial, spotHeight, spotWidth, gen3__cleaningMode, gen3__navigationMode)
            }
            if (gen3__cleaningCategory === CleaningCategory.MAP && selectedZones.length === 1) {
                return GEN3_COMMANDS.startCleaningZone(robot.serial, activeMap.id, selectedZones[0], gen3__cleaningMode, gen3__navigationMode)
            }
            // TODO: with several enabled maps the command doesn't say which one is meant. Verify
            // whether gen3 accepts a `mapId` without a zone and send activeMap.id then.
            return GEN3_COMMANDS.startCleaning(robot.serial, gen3__cleaningCategory, gen3__cleaningMode, gen3__navigationMode)
        }

        // stuff is technically for gen3, but will piggyback of it for now, later make its own separate things? TODO
        if (gen3__cleaningCategory === CleaningCategory.HOUSE) {
            return GEN4_COMMANDS.startCleaning(robot.serial, gen4__cleaningMode, gen4__navigationMode)
        }
        // canStart guarantees a floorplan here; without one the command would clean without the map
        if (!activeMap) return
        // TODO: verify zone selection from the home map on real gen4 robots (D8/D9/D10/D800)
        return GEN4_COMMANDS.startCleaning(robot.serial, gen4__cleaningMode, gen4__navigationMode, activeMap.id, nogoEnabled, selectedZones)
    }

    const startCleaning = async () => {
        setStartError(undefined)
        try {
            await sendStartCommand()
        } catch (err) {
            // The server answers a rejected command with an error status and the robot's reply
            // (gen3: `result`, e.g. "not_on_charge_base"); timeouts have no such field.
            console.error('Failed to start cleaning', err)
            const result = isAxiosError(err) ? err.response?.data?.result : undefined
            setStartError({ detail: typeof result === 'string' ? result : undefined })
        }
    }

    return (
        <div className={styles.home}>

            {/* ── Alerts ── */}
            <div className={styles.alerts}>
                {startError && (
                    <AlertCard
                        type="error"
                        icon={<MdError size={17} />}
                        title={t('home.startFailed')}
                        message={startError.detail}
                        robotType={robot.type}
                        action={t('home.dismissAlert')}
                        onClick={() => setStartError(undefined)}
                    />
                )}
                {robot.type === RobotType.NeatoGen4 && robot.errors && <Gen4AlertCards errors={robot.errors} />}

                {robot.type === RobotType.NeatoGen3 && (
                    <>
                        {robot.error && <AlertCard
                            type="error"
                            icon={<MdError size={17} />}
                            title="error"
                            sub={robot.error}
                            robotType={RobotType.NeatoGen3}
                        />}
                        {robot.alert && <AlertCard
                            type="warning"
                            icon={<MdWarning size={17} />}
                            title="alert"
                            sub={robot.alert}
                            robotType={RobotType.NeatoGen3}
                            action={t('home.dismissAlert')}
                            onClick={() => {
                                GEN3_COMMANDS.dismissCurrentAlert(robot.serial).then((data) => {
                                    // TODO: type and so!
                                    if (data.data.result === 'ok') getGen3State(robot.serial, robot.name)
                                })
                            }}
                        />}
                    </>
                )}
            </div>

            {/* ── Map, or the mascot while there is none ── */}
            {activeMap ? (
                <div className={styles.mapArea}>
                    <CleaningMap
                        key={activeMap.id}
                        map={activeMap}
                        boundaries={boundaries}
                        zones={zones}
                        selectedZoneIds={gen3__cleaningCategory === CleaningCategory.MAP ? selectedZones : NO_SELECTION}
                        onZoneTap={toggleZone}
                    />
                </div>
            ) : (
                <div className={styles.mascotZone}>
                    <div className={styles.statusRing}>
                        {/* <RingProgress pct={75} /> */}
                        <img src={mascot.src} alt={t('home.logoAlt')} className={styles.robotImage} />
                    </div>
                    {persistentMaps && <Link to="/map" className={styles.exploreLink}>{t('home.exploreHint')}</Link>}
                </div>
            )}
            <div className={styles.statusRow}>
                <div className={styles.statusBadge}>
                    {/* <span className={styles.pulseDot} /> */}
                    <span className={styles.statusLabel}>
                        {t(getRobotStateKey(robot))}
                    </span>
                    <hr />
                    <span className={styles.timeAgo}>
                        {lastHeartbeat ? <TimeAgo date={lastHeartbeat} formatter={timeAgoFormatter} /> : t('common.notAvailable')}
                    </span>
                    {/* <span className={styles.statusLabel}>Offline</span> */}
                </div>
            </div>

            {/* ── What to clean ── */}
            {activeMaps.length > 1 && (
                <div className={styles.chips} role="group" aria-label={t('map.maps')}>
                    {activeMaps.map(m => (
                        <Chip key={m.id} label={m.name} active={m.id === activeMap.id} onClick={() => {
                            setChosenMapId(m.id)
                            setSelectedZones([])
                        }} />
                    ))}
                </div>
            )}
            {activeMap && (
                <div className={styles.chips} role="group" aria-label={t('schedule.selectZones')}>
                    <Chip label={t('home.wholeMap')} onClick={selectWholeMap}
                        active={gen3__cleaningCategory === CleaningCategory.MAP && selectedZones.length === 0} />
                    {zones.map(z => (
                        <Chip key={z.id} label={z.name || 'Zone'} onClick={() => toggleZone(z.id)}
                            active={gen3__cleaningCategory === CleaningCategory.MAP && selectedZones.includes(z.id)} />
                    ))}
                </div>
            )}

            {/* ── Stats ── */}
            {/* <div className={styles.statsRow}>
                <div className={styles.statCard}>
                    <div className={styles.statValue}>48<span className={styles.statUnit}>m²</span></div>
                    <div className={styles.statLabel}>Last coverage</div>
                </div>
                <div className={styles.statCard}>
                    <div className={styles.statValue}>15<span className={styles.statUnit}>min</span></div>
                    <div className={styles.statLabel}>Last run time</div>
                </div>
                <div className={styles.statCard}>
                    <div className={styles.statValue}>23<span className={styles.statUnit}>min</span></div>
                    <div className={styles.statLabel}>Avg. run time</div>
                </div>
            </div> */}

            {/* ── Controls ── */}
            <div className={styles.buttons}>
                <div style={{ display: 'flex', flexDirection: 'row', gap: '1rem' }}>
                    <CtrlBtn
                        icon={<FaBell size={22} className={bellAnimating ? styles.bellIcon : ''} />}
                        selection={t('home.locate')}
                        label={t('home.btnExplain.locate')}
                        onClick={() => {
                            setBellAnimating(true);
                            (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).findMe(robot.serial);
                            // Reset animation after all 5 swings complete
                            setTimeout(() => setBellAnimating(false), BELL_MS)
                        }}
                    />

                    <CtrlBtn icon={
                        gen3__cleaningCategory === CleaningCategory.HOUSE ? <FaHouse size={22} /> :
                            gen3__cleaningCategory === CleaningCategory.SPOT ? <BiTargetLock size={22} /> :
                                gen3__cleaningCategory === CleaningCategory.MAP ? <HiMap size={22} /> : <TbAdjustments size={22} />
                    } onClick={() => setCategoryDrawerOpen(true)} selection={
                        gen3__cleaningCategory === CleaningCategory.HOUSE ? t('home.house') :
                            gen3__cleaningCategory === CleaningCategory.SPOT ? t('home.spot') :
                                gen3__cleaningCategory === CleaningCategory.MAP ? t('home.map') : '...'
                    } label={t('home.btnExplain.mode')} />


                    {robot.type === RobotType.NeatoGen3 && (
                        <>

                            {gen3__navigationMode === CleaningNavigationMode.NORMAL && (<CtrlBtn label={t('home.btnExplain.navigation')} icon={<MdCleaningServices color='var(--accent)' size={22} />} onClick={() => gen3__setNavigationMode(CleaningNavigationMode.EXTRA_CARE)} selection={t('modes.normal')} />)}
                            {gen3__navigationMode === CleaningNavigationMode.EXTRA_CARE && (<CtrlBtn label={t('home.btnExplain.navigation')} icon={<MdOutlineHealthAndSafety color='var(--warn)' size={22} />} onClick={() => gen3__setNavigationMode(CleaningNavigationMode.DEEP)} selection={t('modes.extraCare')} />)}
                            {gen3__navigationMode === CleaningNavigationMode.DEEP && (<CtrlBtn label={t('home.btnExplain.navigation')} icon={<MdAutoAwesome color='var(--violet)' size={22} />} onClick={() => gen3__setNavigationMode(CleaningNavigationMode.NORMAL)} selection={t('modes.deep')} />)}

                            {gen3__cleaningMode === CleaningMode.ECO && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<TbLeaf size={22} color='lime' />} onClick={() => gen3__setCleaningMode(CleaningMode.NORMAL)} selection={t('modes.eco')} />)}
                            {gen3__cleaningMode === CleaningMode.NORMAL && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<FaFan size={22} color='orange' />} onClick={() => gen3__setCleaningMode(CleaningMode.ECO)} selection={t('modes.normal')} />)}
                        </>
                    )}

                    {robot.type === RobotType.NeatoGen4 && (
                        <>
                            {gen4__navigationMode === Neato.Gen4.CleaningNavigationMode.NORMAL && (<CtrlBtn label={t('home.btnExplain.navigation')} icon={<MdCleaningServices color='var(--accent)' size={22} />} onClick={() => gen4__setNavigationMode(Neato.Gen4.CleaningNavigationMode.GENTLE)} selection={t('modes.normal')} />)}
                            {gen4__navigationMode === Neato.Gen4.CleaningNavigationMode.GENTLE && (<CtrlBtn label={t('home.btnExplain.navigation')} icon={<MdOutlineHealthAndSafety color='var(--warn)' size={22} />} onClick={() => gen4__setNavigationMode(Neato.Gen4.CleaningNavigationMode.NORMAL)} selection={t('modes.gentle')} />)}

                            {/* TODO: verify hardware in other gen4 robots, read more at the "isGen4D10" func */}
                            {gen4__cleaningMode === Neato.Gen4.CleaningMode.ECO && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<TbLeaf size={22} color='lime' />} onClick={() => gen4__setCleaningMode(Neato.Gen4.CleaningMode.TURBO)} selection={t('modes.eco')} />)}
                            {gen4__cleaningMode === Neato.Gen4.CleaningMode.TURBO && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<FaFan size={22} color='orange' />} onClick={() => gen4__setCleaningMode(isGen4D10(robot) ? Neato.Gen4.CleaningMode.MAX : Neato.Gen4.CleaningMode.ECO)} selection={t('modes.turbo')} />)}
                            {isGen4D10(robot) && (
                                <>
                                    {gen4__cleaningMode === Neato.Gen4.CleaningMode.MAX && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<FaGaugeHigh size={22} color='orange' />} onClick={() => gen4__setCleaningMode(Neato.Gen4.CleaningMode.AUTO)} selection={t('modes.max')} />)}
                                    {gen4__cleaningMode === Neato.Gen4.CleaningMode.AUTO && (<CtrlBtn label={t('home.btnExplain.cleaning')} icon={<MdMotionPhotosAuto size={22} color='purple' />} onClick={() => gen4__setCleaningMode(Neato.Gen4.CleaningMode.ECO)} selection={t('modes.auto')} />)}
                                </>
                            )}
                        </>
                    )}

                </div>

                <div style={{ display: 'flex', flexDirection: 'row', gap: '2rem', paddingBottom: '2rem', alignItems: 'center' }}>
                    <CtrlBtn disabled={
                        robot.type === RobotType.NeatoGen3 ? !robot.availableCommands.stop :
                            robot.type === RobotType.NeatoGen4 ? !robot.availableCommands.cancel : true
                    } icon={<FaStop size={22} />} selection={t('home.stop')} onClick={() => {
                        (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).stopCleaning(robot.serial);
                    }} />


                    {robot.availableCommands.pause ? (
                        <button className={`${styles.start} ${!robot.availableCommands.pause ? styles.disabled : ''}`} aria-label={t('home.pauseCleaning')} onClick={() => {
                            (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).pauseCleaning(robot.serial);
                        }}>
                            <IoMdPause size={34} />
                        </button>

                    ) :

                        robot.availableCommands?.resume ? (
                            <button className={`${styles.start} ${!robot.availableCommands?.resume ? styles.disabled : ''}`} aria-label={t('home.resumeCleaning')} onClick={() => {
                                (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).resumeCleaning(robot.serial)
                            }}>
                                <IoMdPlay size={34} />
                            </button>
                        ) : (
                            <button className={`${styles.start} ${!canStart ? styles.disabled : ''}`} disabled={!canStart} aria-label={t('home.startCleaning')} onClick={startCleaning}>
                                <IoMdPlay size={34} />
                            </button>
                        )
                    }

                    {/* if pause is possible, show the send to base, if gotobase is possible, also show the ctrlbtn */}
                    <CtrlBtn
                        disabled={
                            !robot.availableCommands.pause &&
                            !(
                                robot.type === RobotType.NeatoGen3
                                    ? robot.availableCommands.goToBase
                                    : robot.type === RobotType.NeatoGen4
                                        ? robot.availableCommands.return_to_base
                                        : false
                            )
                        }
                        icon={<TbHome size={22} />}
                        selection={t('home.base')}
                        onClick={() => {
                            if (robot.availableCommands.pause) {
                                (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).pauseCleaning(robot.serial).then(() => {
                                    setTimeout(() => {
                                        (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).sendToBase(robot.serial);
                                    }, 3500) // pulled my my arsle, more trial and error needed here! TODO: flag based actions, not in initial release however
                                })
                            } else (robot.type === RobotType.NeatoGen3 ? GEN3_COMMANDS : GEN4_COMMANDS).sendToBase(robot.serial);
                        }} />
                </div>

                {robot.availableCommands.start && (
                    <div className={styles.startHint} role="status">
                        <strong>{startLabel}</strong>
                        {startBlockedHint && <span>{startBlockedHint}</span>}
                        {hasActiveMap && gen3__cleaningCategory === CleaningCategory.HOUSE && <span>{t('home.houseIgnoresNogo')}</span>}
                    </div>
                )}
            </div>

            <Drawer open={categoryDrawerOpen} handle={false} onOpenChange={(open) => setCategoryDrawerOpen(open)} openHeightPercent={40} title={t('home.selectMode')}>
                <div className={styles.drawerContent}>
                    {/* Category Selection */}

                    <Input
                        type="select"
                        label={t('common.mode')}
                        options={[
                            { value: CleaningCategory.MAP, label: t('home.map') },
                            { value: CleaningCategory.HOUSE, label: t('home.house') },
                            // once again here, we just piggyback off gen3 cleaning category for now, later make its own separate thing! TODO
                            ...(robot.type === RobotType.NeatoGen3 ? [{ value: CleaningCategory.SPOT, label: t('home.spot') }] : []),
                        ]}
                        value={gen3__cleaningCategory}
                        onChange={(value) => gen3__setCleaningCategory(value)}
                        extraInfo={
                            gen3__cleaningCategory === CleaningCategory.MAP ? t('home.modeMapInfo') :
                                gen3__cleaningCategory === CleaningCategory.HOUSE ? t('home.modeHouseInfo') :
                                    gen3__cleaningCategory === CleaningCategory.SPOT ? t('home.modeSpotInfo') : ''
                        }
                    />


                    {/* Map Settings (zones are picked on the map / in the chips) */}
                    {gen3__cleaningCategory === CleaningCategory.MAP && robot.type === RobotType.NeatoGen4 && boundaries.length > 0 && (
                        <Input
                            type="switch"
                            label={t('schedule.useNogoLayer')}
                            value={nogoEnabled}
                            onChange={setNogoEnabled}
                        />
                    )}


                    {/* Spot Settings */}
                    {gen3__cleaningCategory === CleaningCategory.SPOT && (
                        <div className={styles.spotSettings}>
                            {/* Height Slider */}
                            <div className={styles.sliderSection}>
                                <div className={styles.sliderLabel}>
                                    {t('home.height')}: <span className={styles.sliderValue}>{formatLength(spotHeight)}</span>
                                </div>
                                <input
                                    type="range"
                                    min="100"
                                    max="400"
                                    value={spotHeight}
                                    onChange={(e) => setSpotHeight(Number(e.target.value))}
                                    className={styles.sliderInput}
                                />
                            </div>

                            {/* Width Slider */}
                            <div className={styles.sliderSection}>
                                <div className={styles.sliderLabel}>
                                    {t('home.width')}: <span className={styles.sliderValue}>{formatLength(spotWidth)}</span>
                                </div>
                                <input
                                    type="range"
                                    min="100"
                                    max="400"
                                    value={spotWidth}
                                    onChange={(e) => setSpotWidth(Number(e.target.value))}
                                    className={styles.sliderInput}
                                />
                            </div>
                        </div>
                    )}

                    {/* OK Button */}
                    <button className={styles.okButton} onClick={() => setCategoryDrawerOpen(false)}>
                        {t('common.ok')}
                    </button>
                </div>
                
                {startBlockedHint && (
                    <span style={{ width: '90%', display: 'flex', margin: 'auto auto 0 auto', paddingTop: '1rem', opacity: 0.5, textAlign: 'center', fontSize: '1.3rem' }}>
                        {startBlockedHint}
                    </span>
                )}

            </Drawer>

        </div>
    )
}
