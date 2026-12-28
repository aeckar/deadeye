import log from '@/logger'

/** Resolves once every task added so far has been run. */
let lastTask: Promise<void> = Promise.resolve()

/**
 * Runs asynchronous tasks one at a time in the order they were added, so that each task
 * sees the results of those before it. There is a single queue, shared by all callers.
 *
 * A task must not wait for another task that it adds, since both would wait for each other.
 *
 * Exceptions are logged so that later tasks can still be run.
 */
export function enqueueTask(task: () => Promise<void>): Promise<void> {
    lastTask = lastTask.then(task).catch(e => log.error(`Exception while running task: ${e}`))
    return lastTask
}
