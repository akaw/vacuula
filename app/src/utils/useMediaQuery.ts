import { useCallback, useSyncExternalStore } from 'react'

// Keep in sync with $desktop in variables.scss.
export const DESKTOP_QUERY = '(min-width: 1024px)'

export function useMediaQuery(query: string): boolean {
    const subscribe = useCallback((onChange: () => void) => {
        const mq = window.matchMedia(query)
        mq.addEventListener('change', onChange)
        return () => mq.removeEventListener('change', onChange)
    }, [query])
    return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches)
}

export const useIsDesktop = () => useMediaQuery(DESKTOP_QUERY)
