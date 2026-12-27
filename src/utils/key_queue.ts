import log from '@/logger'

/** Resolves once every key pressed so far has been handled. */
let lastKey: Promise<void> = Promise.resolve()

/**
 * Handles keys one at a time in the order they were pressed, since the document
 * and selection are outdated until the edit made by the previous key is applied.
 *
 * Do not call this function from within a handler and wait for the result,
 * since both would wait for each other.
 *
 * Exceptions are logged so that later keys can still be handled.
 */
export function enqueueKey(handler: () => Promise<void>): Promise<void> {
    lastKey = lastKey.then(handler).catch(e => log.error(`Exception while handling key: ${e}`))
    return lastKey
}
