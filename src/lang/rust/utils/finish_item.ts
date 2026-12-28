//! Moves to the end of the current item in a list when `,` is typed anywhere inside of it.
//!
//! Used by the completion for `,`. Finds the list using `code_view.ts`, and joins separate words
//! before the cursor using `match_name.ts`.
import rustScopes from '@/lang/rust/scopes'
import CodeView from '@/lang/rust/utils/code_view'
import { joinWords } from '@/lang/rust/utils/match_name'
import { CompletionContext, CursorEdit } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import EditBuilder from '@/utils/edits'

/** Scopes whose curly brackets contain items, aside from imports. */
const LIST_SCOPES: ReadonlySet<string | undefined> = new Set([
    'structLiteral',
    'struct',
    'enum',
    'enumEntryStruct',
    'match',
])

/**
 * Returns the edit that adds a comma after the item at the cursor in the nearest list, or
 * `undefined` if `,` should be typed as usual, such as if the cursor is already there.
 *
 * Called by the completion for `,`:
 * 1. {@link CodeView} is used to move out of brackets until reaching those of a list
 * 2. {@link joinWords} combines separate words before the cursor
 * 3. {@link EditBuilder} adds the comma and places the cursor
 *
 * The counterpart for `;` is `finishStatement` in `finish_statement.ts`. Unlike its rules, the
 * helpers here do not call each other across blocks, so they are nested functions, not a class.
 */
export function finishItem(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): CursorEdit | undefined {
    const code = CodeView.newInstance(ctx)
    const { text, tokens, cursor, nextIdx } = code
    if (code.isInText || ctx.inScope('macroRules')) {
        return undefined
    }
    let openIdx = code.openBefore(nextIdx)
    let idx = nextIdx
    const isTypeArg = isAfterOpenAngle()
    while (!isTypeArg && openIdx !== -1 && !isList(openIdx)) {
        const closeIdx = code.matchOf(openIdx)
        const isBlock = !code.isGroup(openIdx)
        if (closeIdx === -1 || (isBlock && nextIdx !== closeIdx)) {
            return undefined
        }
        idx = closeIdx + 1
        openIdx = code.openBefore(openIdx)
    }
    if (openIdx === -1 && !isTypeArg) {
        return undefined
    }
    const end = itemEnd(idx)
    const words = code.hasWordBefore ? joinWords(ctx, nextIdx) : undefined
    if (end === undefined || (end === cursor && !words)) {
        return undefined
    }
    const edits = EditBuilder.newInstance(ctx.docInfo.document)
    if (words) {
        edits.replace(words.begin, words.end, words.name)
    }
    const hasSpace = end < cursor && text.slice(end, cursor).trim() === ''
    return edits.finish(end, hasSpace ? cursor : end, ',')

    /** Returns true if the cursor is in type arguments, directly inside of the nearest bracket. */
    function isAfterOpenAngle(): boolean {
        let depth = 0
        for (let idx = nextIdx - 1; idx > openIdx && depth >= 0; --idx) {
            if (code.kindAt(idx) === 'SEMICOLON') {
                break
            }
            depth -= code.angleDepth(idx)
            idx = code.isClose(idx) ? code.matchOf(idx) : idx
        }
        return depth < 0
    }

    /** Returns true if these brackets contain items that are separated by commas. */
    function isList(openIdx: number): boolean {
        const prevKind = code.kindAt(openIdx - 1)
        switch (code.kindAt(openIdx)) {
            case 'OPEN_CURLY':
                return (
                    prevKind === 'PATH_SEP' ||
                    prevKind === 'USE' ||
                    LIST_SCOPES.has(code.scopeIn(openIdx))
                )
            case 'OPEN_BRAC':
                return !code.isAttribute(openIdx) && !code.isOperandEnd(openIdx - 1)
            case 'OPEN_PAREN':
                return isCallee(openIdx - 1) || !isOperand(openIdx)
            default:
                return true
        }
    }

    /** Returns true if arguments follow the token. */
    function isCallee(idx: number): boolean {
        return code.kindAt(idx) === 'BANG'
            ? code.isWord(idx - 1) && tokens[idx - 1].end === tokens[idx].begin // macro
            : code.isOperandEnd(idx) || code.angleDepth(idx) < 0
    }

    /** Returns true if these parentheses are part of a calculation, instead of a tuple. */
    function isOperand(openIdx: number): boolean {
        const closeIdx = code.matchOf(openIdx)
        const prevKind = code.kindAt(openIdx - 1)
        const nextKind = code.kindAt(closeIdx + 1)
        return (
            code.findOuter('COMMA', openIdx + 1, closeIdx - 1) === -1 &&
            (prevKind === 'BANG' ||
                nextKind === 'DOT' ||
                nextKind === 'QMARK' ||
                code.isOperator(closeIdx + 1) ||
                (code.isOperator(openIdx - 1) && code.isOperandEnd(openIdx - 2)))
        )
    }

    /** Returns the offset after the item, or `undefined` if there is none. */
    function itemEnd(startIdx: number): number | undefined {
        let depth = 0
        let idx = startIdx
        while (idx < tokens.length && !code.isClose(idx)) {
            const kind = code.kindAt(idx)
            const change = code.angleDepth(idx)
            if (kind === 'SEMICOLON') {
                break
            } else if (change > 0 || depth + change >= 0) {
                depth += change
            } else if (isTypeArg) {
                if (depth !== 0) {
                    return tokens[idx].begin + depth // between the brackets of `>>`
                }
                break
            }
            if (depth === 0 && (kind === 'COMMA' || code.isBoundary(idx, openIdx))) {
                break
            }
            idx = (code.isOpen(idx) ? code.matchOf(idx) : idx) + 1
            if (idx === 0) {
                return undefined // missing bracket
            }
        }
        let lastIdx = idx - 1
        while (code.isComment(lastIdx)) {
            lastIdx -= 1
        }
        return lastIdx <= openIdx || code.kindAt(lastIdx) === 'COMMA'
            ? undefined
            : tokens[lastIdx].end
    }
}
