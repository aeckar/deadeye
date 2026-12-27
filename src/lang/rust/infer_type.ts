const BOOL_PREFIX = new Set(['is', 'has', 'can', 'will', 'should'])
const USIZE_SUFFIX = new Set([
    'idx',
    'index',
    'pos',
    'len',
    'ct',
    'count',
    'cap',
    'capacity',
    'size',
    'sz',
])

/**
 * Returns the most probable type that the identifier with the given chunks
 * will be given, or `undefined` if there is none.
 */
export function inferType(chunks: readonly string[]): string | undefined {
    if (USIZE_SUFFIX.has(chunks.at(-1)!)) {
        return 'usize'
    }
    if (chunks.length > 1 && BOOL_PREFIX.has(chunks[0])) {
        return 'bool'
    }
    return undefined
}
