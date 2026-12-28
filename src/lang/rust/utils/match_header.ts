//! Expands the letters before a function into modifiers, such as `paf` into `pub async fn`.
//!
//! Used by the function header completions, and independent of the other utilities.
//! Only reads the line itself. Whether a function can be declared there is up to the completion.

const MODIFIER = /pub(?:\([^)]*\))?|const|async|unsafe|extern(?:\s+"[^"]*")?/
const HEADER = new RegExp(`^\\s*((?:(?:${MODIFIER.source})\\s+)*)([pcaux]*)(f?)$`)

/** Snippets for each flag, in the order that modifiers must be written. */
const FLAGS: Readonly<Record<string, string>> = {
    p: 'pub',
    c: 'const',
    a: 'async',
    u: 'unsafe',
    x: 'extern "${1:C}"',
}

/**
 * Returns the snippet that replaces every modifier before the cursor,
 * given the line to the left and right of it.
 *
 * Flags are expanded either before `f`, which declares a function, or before an existing `fn`.
 *
 * Returns `undefined` if there is nothing to expand, a modifier is repeated,
 * or for `const async fn`, which is not valid Rust.
 */
export function matchHeader(left: string, right: string): string | undefined {
    const found = HEADER.exec(left)
    if (!found) {
        return undefined
    }
    const [, written, flags, form] = found
    if (form !== '' ? right.trim() !== '' : flags === '' || !/^fn\b/.test(right)) {
        return undefined
    }
    const modifiers = [...flags].map(e => FLAGS[e])
    for (const [modifier] of written.matchAll(new RegExp(MODIFIER, 'g'))) {
        modifiers.push(modifier.replace(/[\\$}]/g, '\\$&'))
    }
    const order = Object.values(FLAGS).map(e => e.slice(0, 3)) // unique for each modifier
    const ranks = modifiers.map(e => order.indexOf(e.slice(0, 3)))
    if (new Set(ranks).size !== ranks.length || (ranks.includes(1) && ranks.includes(2))) {
        return undefined
    }
    modifiers.sort((a, b) => order.indexOf(a.slice(0, 3)) - order.indexOf(b.slice(0, 3)))
    if (form !== '') {
        modifiers.push('fn')
    }
    return modifiers.join(' ') + ' '
}
