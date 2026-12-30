import { useEffect } from 'react'
import { GEN3_COMMANDS } from '../http/gen3'
import type { NoGoLine, Zone } from '../components/map/types'
import { useRobot } from '../context/useRobot'
import { RobotType, type Neato } from '../types'
import { createLoader, type Loader } from './createLoader'
import { persistentMapsLoader, usePersistentMaps } from './resources'

export type Boundaries = (NoGoLine | Zone)[]

// Per robot: map id -> boundaries. The fetcher loads the enabled maps one at a time and
// skips the ones already cached. Each map is merged into the cache as it arrives, so a
// slow full load can't overwrite a newer single-map refresh.
const gen3BoundariesLoader: Loader<[string], Record<string, Boundaries>> = createLoader(async (serial: string) => {
    const maps = (persistentMapsLoader.peek(serial) ?? []) as Neato.Gen3.PersistentMap[]
    for (const map of maps) {
        if (!map.enabled || gen3BoundariesLoader.peek(serial)?.[map.id]) continue
        try {
            await fetchGen3MapBoundaries(serial, map.id)
        } catch (err) {
            console.error('Failed to fetch boundaries for map', map.id, err)
        }
    }
    return gen3BoundariesLoader.peek(serial) ?? {}
})

// fetch one map from the robot and save it in the cache
export async function fetchGen3MapBoundaries(serial: string, mapId: string) {
    const res = await GEN3_COMMANDS.getMapBoundaries(serial, mapId)
    const boundaries: Boundaries = res.data.data.boundaries ?? []
    gen3BoundariesLoader.setData(prev => ({ ...prev, [mapId]: boundaries }), serial)
    return boundaries
}

/** Boundaries per enabled map of the current robot; re-renders as they load. Undefined for gen4. */
export function useGen3Boundaries(): Record<string, Boundaries> | undefined {
    const { robot } = useRobot()
    const { data: persistentMaps } = usePersistentMaps()
    const { data: boundaries } = gen3BoundariesLoader.useValue(robot.serial)

    useEffect(() => {
        if (robot.type !== RobotType.NeatoGen3 || !persistentMaps) return
        gen3BoundariesLoader.request(robot.serial)
    }, [robot.serial, robot.type, persistentMaps])

    return boundaries
}

/** Zones of all enabled maps of the current robot. Empty for gen4. */
export function useGen3Zones(): { map: Neato.Gen3.PersistentMap, zone: Zone }[] {
    const { robot } = useRobot()
    const { data: persistentMaps } = usePersistentMaps()
    const boundaries = useGen3Boundaries()

    if (robot.type !== RobotType.NeatoGen3) return []
    return ((persistentMaps ?? []) as Neato.Gen3.PersistentMap[])
        .filter(map => map.enabled)
        .flatMap(map => (boundaries?.[map.id] ?? [])
            .filter((b): b is Zone => b.type === 'polygon')
            .map(zone => ({ map, zone })))
}
