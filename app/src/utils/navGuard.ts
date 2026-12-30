// Unsaved-changes guard for in-app navigation. The app uses <BrowserRouter>, which has
// no useBlocker, so a page with unsaved work registers a message here and the navbar
// asks before leaving. Browser reloads/closes are covered with beforeunload by the page.
let guardMessage: string | null = null

export function setNavGuard(message: string | null) {
    guardMessage = message
}

/** True when navigation may proceed (nothing unsaved, or the user agreed to discard it). */
export function confirmLeave(): boolean {
    return !guardMessage || window.confirm(guardMessage)
}
