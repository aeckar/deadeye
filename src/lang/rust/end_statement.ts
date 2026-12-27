//! Ends the statement at the cursor when `;` is typed.
import { angleDepth, anglesEnd, isOpenAngle, parsePostfix, topLevel } from '@/lang/rust/expression'
import { OPERAND_KINDS } from '@/lang/rust/extract_target'
import { Edits, Line, NEW_LINE_KEYS } from '@/lang/rust/line'
import { matchItemName } from '@/lang/rust/match_name'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { UnknownTokenKind } from '@/schema/syntax'
import { isInText } from '@/utils/bracket_keys'
import { closeOf, isClose, isOpen, openBefore } from '@/utils/brackets'
import { TRIVIA } from '@/utils/constants'

/** Contents of these may not be Rust at all. */
const EXCLUDED_SCOPES: readonly string[] = ['macroRules', 'macroArm', 'macroArmParams', 'procMacro']

/** Blocks where each item is separated by a comma, instead of consisting of statements. */
const LIST_SCOPES: readonly string[] = [
    'struct',
    'enum',
    'enumEntryStruct',
    'structLiteral',
    'match',
]

/** Blocks that never have a value. */
const VOID_SCOPES: readonly string[] = [
    'loop',
    'whileLoop',
    'forLoop',
    'trait',
    'impl',
    'mod',
    'externBlock',
]

/** Tokens that cannot be the last of a statement. */
const UNFINISHED_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'EQUALS',
    'PLUS',
    'MINUS',
    'ASTERISK',
    'SLASH',
    'REM',
    'AND',
    'OR',
    'XOR',
    'AND_AND',
    'OR_OR',
    'SHL',
    'EQ_EQ',
    'NOT_EQ',
    'LE',
    'GE',
    'OPEN_ANGLE',
    'PLUS_ASSIGN',
    'MINUS_ASSIGN',
    'MULT_ASSIGN',
    'DIV_ASSIGN',
    'REM_ASSIGN',
    'AND_ASSIGN',
    'OR_ASSIGN',
    'XOR_ASSIGN',
    'SHL_ASSIGN',
    'SHR_ASSIGN',
    'COLON',
    'COMMA',
    'DOT',
    'PATH_SEP',
    'TURBOFISH',
    'FAT_ARROW',
    'THIN_ARROW',
    'HASH',
    'OPEN_CLOSURE_PARAMS',
    'CLOSE_CLOSURE_PARAMS',
    'LET',
    'CONST',
    'STATIC',
    'MUT',
    'REF',
    'AS',
    'IN',
    'DYN',
    'WHERE',
    'FN',
    'TYPE',
    'USE',
    'PUB',
    'UNSAFE',
    'STRUCT',
    'MOD',
    'IF',
    'MATCH',
    'WHILE',
    'FOR',
    'ELSE',
    'LOOP',
])

/** Tokens at the beginning of a line that continue the previous one. */
const CONTINUED_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'DOT',
    'QMARK',
    'EQUALS',
    'PLUS',
    'SLASH',
    'REM',
    'OR',
    'XOR',
    'OR_OR',
    'SHL',
    'SHR',
    'EQ_EQ',
    'NOT_EQ',
    'LE',
    'GE',
    'CLOSE_ANGLE',
    'COLON',
    'COMMA',
    'AS',
    'THIN_ARROW',
    'FAT_ARROW',
    'WHERE',
    'ELSE',
])

/** Tokens at the beginning of a line that `{` may follow in its own line. */
const BLOCK_START: ReadonlySet<UnknownTokenKind> = new Set([
    'DOT',
    'AND_AND',
    'OR_OR',
    'WHERE',
    'CLOSE_PAREN',
])

/** Also used before an operand or type, so these only continue the previous line if followed by a space. */
const AMBIGUOUS_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'OPEN_ANGLE',
    'MINUS',
    'ASTERISK',
    'AND',
    'AND_AND',
])

/** Tokens before the first one that tells what a statement is. */
const PREFIX_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'PUB',
    'UNSAFE',
    'ASYNC',
    'CONST',
    'EXTERN',
    'STRING',
    'LIFETIME',
    'COLON',
])
const BLOCK_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'IF',
    'MATCH',
    'LOOP',
    'WHILE',
    'FOR',
    'FN',
    'STRUCT',
    'UNION',
    'ENUM',
    'TRAIT',
    'IMPL',
    'MOD',
    'OPEN_CURLY',
])

/** Statements that are not valid without a block. */
const HEADER_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'IF',
    'MATCH',
    'LOOP',
    'WHILE',
    'FOR',
    'ENUM',
    'UNION',
    'TRAIT',
    'IMPL',
])
const EXPR_HEADER_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['IF', 'MATCH', 'WHILE'])
const ITEM_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['STRUCT', 'UNION', 'ENUM'])
const JUMP_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['RETURN', 'BREAK', 'CONTINUE'])

/** Statements that never have a value. */
const VOID_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    ...JUMP_KINDS,
    'LET',
    'CONST',
    'STATIC',
    'USE',
    'TYPE',
    'FN',
    'STRUCT',
    'MOD',
    'PUB',
])
/** Only used in the definition of a macro. */
const MACRO_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['META_ID', 'DOLLAR'])
const ASSIGN_KIND = /^(?:EQUALS|[A-Z]+_ASSIGN)$/

/** Macros that do nothing as a statement. */
const PURE_MACROS: readonly string[] = ['vec', 'format', 'matches', 'concat', 'stringify']

/** The range of a statement as indices of tokens, excluding comments around it. */
type Statement = {
    /** The `{` of the block that contains this, or -1 if this is a top-level item. */
    readonly block: number
    readonly begin: number

    /** The index of the last token, excluding the semicolon. */
    readonly last: number
    readonly hasSemicolon: boolean

    /** The kind of the first token, aside from modifiers and labels. */
    readonly kind: UnknownTokenKind

    /** If true, this is a block that no semicolon is needed after. */
    readonly isBlock: boolean
}

/**
 * Ends the statement at the cursor and begins the next line.
 *
 * Leaves the current block if nothing can follow in it.
 */
export function endRustStatement(ctx: KeyContext): KeyEdit | undefined {
    if (ctx.keyIn !== ';') {
        return undefined
    }
    const { text, tokens, cursor } = ctx
    const line = Line.newInstance(ctx)
    const { cursorIdx } = line
    const touching = tokens[cursorIdx - 1]
    const isInName =
        touching?.end > cursor && /^\p{XID_Continue}+$/u.test(line.textOf(cursorIdx - 1))
    if (
        (isInText(ctx) && !isInName) ||
        ctx.scopesAt(cursor).some(e => EXCLUDED_SCOPES.includes(e.kind))
    ) {
        return undefined
    }
    const edits = Edits.newInstance(cursor)
    const item = matchItemName(line.text.slice(line.begin, cursor))
    if (item && text.slice(cursor, line.end).trim() === '') {
        if (ctx.isRepeated || !['struct', 'mod'].includes(item.keyword)) {
            return undefined
        }
        const begin = cursor - item.length
        return edits
            .replace(begin, cursor, item.name + ';' + line.newLine(), true)
            .finish({ skipsKey: true, skipsNext: NEW_LINE_KEYS, isRevertible: true })
    }

    // Find every bracket around the cursor in the same statement
    const groups: number[] = []
    let block = openBefore(tokens, cursorIdx)
    while (block !== -1 && !isStatementBlock(block)) {
        const close = closeOf(tokens, block)
        if (close === -1 || (line.macroName(block) && line.kindAt(block) === 'OPEN_CURLY')) {
            return undefined
        }
        groups.push(block)
        block = openBefore(tokens, block)
    }
    const array = groups.find(e => line.kindAt(e) === 'OPEN_BRAC')
    if (array !== undefined && needsLength(array)) {
        if (!ctx.isRepeated) {
            const close = closeOf(tokens, array)
            const { end } = tokens[close - 1]
            return edits.replace(end, tokens[close].begin, '; ').finish({
                cursor: end + '; '.length,
                skipsKey: true,
                skipsNext: ' ',
                isRevertible: true,
            })
        }
    } else if (ctx.isRepeated) {
        return undefined
    }
    const isBlank = text.slice(line.begin, line.end).trim() === ''
    const anchor = groups.at(-1) ?? anchorAtCursor()
    const found = anchor === undefined ? undefined : statementAt(anchor, block)
    if (
        !found ||
        tokens.slice(found.begin, found.last + 1).some(e => e.isUnknown || MACRO_KINDS.has(e.kind))
    ) {
        return undefined
    }
    const isInBody = line.kindAt(groups.at(-1) ?? -1) === 'OPEN_CURLY'
    if (found.isBlock ? !isInBody : isIncomplete(found)) {
        return undefined
    }
    if (groups.some(e => !isListFinished(e))) {
        return undefined
    }
    for (const open of groups) {
        tidyList(open)
    }
    return endStatement(found)

    /** Returns the index of a token at the cursor that is not inside of any brackets. */
    function anchorAtCursor(): number | undefined {
        const prev = cursorIdx - 1
        const hasPrev = prev > block && tokens[prev].begin >= line.begin
        if (hasPrev && line.kindAt(prev) !== 'SEMICOLON') {
            return isClose(tokens[prev]) ? openBefore(tokens, prev) : prev
        }
        const next = tokens[cursorIdx]
        return next &&
            next.begin < line.end &&
            !isClose(next) &&
            line.kindAt(cursorIdx) !== 'SEMICOLON'
            ? cursorIdx
            : undefined
    }

    /** Returns true if `;` belongs in these brackets, as in `[u8; 2]`. */
    function needsLength(open: number): boolean {
        const close = closeOf(tokens, open)
        const isIndex = OPERAND_KINDS.has(line.kindAt(open - 1) ?? 'UNKNOWN')
        return (
            !isIndex &&
            line.kindAt(open - 1) !== 'HASH' &&
            open + 1 < close &&
            !isUnfinished(close - 1) &&
            !topLevel(tokens, open + 1, close).some(e =>
                ['COMMA', 'SEMICOLON'].includes(line.kindAt(e)!),
            )
        )
    }

    /** Returns true if the given `{` opens a block that contains statements or items. */
    function isStatementBlock(open: number): boolean {
        return (
            line.kindAt(open) === 'OPEN_CURLY' &&
            !['PATH_SEP', 'USE'].includes(line.kindAt(open - 1) ?? '') &&
            line.macroName(open) === undefined &&
            !LIST_SCOPES.includes(line.blockScope(open) ?? '')
        )
    }

    /** Returns the statement in the given block that contains a token directly inside of it. */
    function statementAt(anchor: number, block: number): Statement | undefined {
        let begin = anchor
        while (begin > block + 1 && !isBoundary(begin)) {
            begin = isClose(tokens[begin - 1]) ? openBefore(tokens, begin - 1) : begin - 1
            if (begin === -1) {
                return undefined
            }
        }
        while (isComment(begin)) {
            begin += 1
        }
        let last = anchor
        let next = anchor
        while (true) {
            if (isOpen(tokens[next])) {
                next = closeOf(tokens, next)
                if (next === -1) {
                    return undefined
                }
            }
            last = next
            next += 1
            while (isComment(next)) {
                next += 1
            }
            const isEnd = next >= tokens.length || isClose(tokens[next])
            if (isEnd || line.kindAt(next) === 'SEMICOLON' || isBoundary(next)) {
                break
            }
        }
        const hasSemicolon = line.kindAt(next) === 'SEMICOLON'
        let first = begin
        while (first < last && PREFIX_KINDS.has(line.kindAt(first)!)) {
            first += 1
            if (line.kindAt(first) === 'OPEN_PAREN') {
                first = closeOf(tokens, first) + 1 // `pub(crate)`
            }
        }
        const kind = line.kindAt(first)!
        const isBlock = line.kindAt(last) === 'CLOSE_CURLY' && (BLOCK_KINDS.has(kind) || isMacro())
        return { block, begin, last, hasSemicolon, kind, isBlock }

        function isMacro(): boolean {
            return line.macroName(openBefore(tokens, last)) !== undefined && first === begin
        }
    }

    /** Returns true if a statement begins at this token. */
    function isBoundary(idx: number): boolean {
        let prev = idx - 1
        while (isComment(prev)) {
            prev -= 1
        }
        const prevKind = line.kindAt(prev)
        if (prevKind === undefined || prevKind === 'SEMICOLON') {
            return true
        }
        const kind = line.kindAt(idx)!
        const { end, begin } = tokens[idx]
        if (!text.slice(tokens[prev].end, begin).includes('\n')) {
            return false
        }
        if (isUnfinished(prev)) {
            return false
        }
        if (AMBIGUOUS_KINDS.has(kind)) {
            return !/\s/.test(text[end])
        }
        if (kind === 'OPEN_CURLY') {
            return !BLOCK_START.has(line.kindAt(line.firstInLine(prev))!)
        }
        return !CONTINUED_KINDS.has(kind)
    }

    /** Returns true if another token must follow this one. */
    function isUnfinished(idx: number): boolean {
        const kind = line.kindAt(idx)!
        const prevKind = line.kindAt(idx - 1)
        const isGlob = kind === 'ASTERISK' && prevKind === 'PATH_SEP'
        const isFloat = kind === 'DOT' && prevKind === 'INTEGER' // `1.`
        return UNFINISHED_KINDS.has(kind) && !isGlob && !isFloat
    }

    function isComment(idx: number): boolean {
        return (TRIVIA as readonly UnknownTokenKind[]).includes(line.kindAt(idx) ?? 'UNKNOWN')
    }

    /** Returns true if this cannot be ended yet, or is only valid with a block. */
    function isIncomplete({ begin, last, kind }: Statement): boolean {
        return (
            isUnfinished(last) ||
            HEADER_KINDS.has(kind) ||
            kind === 'HASH' ||
            topLevel(tokens, begin, last + 1).some(
                (e, idx, pool) =>
                    isUnclosedAngle(e) ||
                    (EXPR_HEADER_KINDS.has(line.kindAt(e)!) &&
                        !pool.slice(idx).some(f => line.kindAt(f) === 'OPEN_CURLY')),
            )
        )

        function isUnclosedAngle(idx: number): boolean {
            const end = anglesEnd(tokens, idx, last + 1)
            return isOpenAngle(tokens, idx) && angleDepth(tokens[end - 1]) >= 0
        }
    }

    /** Returns true if the last item in the list is not missing a value. */
    function isListFinished(open: number): boolean {
        const last = closeOf(tokens, open) - 1
        return last === open || line.kindAt(last) === 'COMMA' || !isUnfinished(last)
    }

    /** Removes the blank line at the cursor, and adds a missing trailing comma. */
    function tidyList(open: number) {
        const close = closeOf(tokens, open)
        const isInside = open === groups[0]
        if (open + 1 === close) {
            edits.replace(tokens[open].end, tokens[close].begin, '')
            return
        }
        if (isInside && isBlank) {
            edits.replace(line.begin - ctx.eol.length, line.end, '')
        }
        if (!line.endsLine(open) || !line.endsLine(close - 1)) {
            return
        }
        const last = close - 1
        const commas = topLevel(tokens, open + 1, close).filter(e => line.kindAt(e) === 'COMMA')
        const itemBegin = (commas.at(-1) ?? open) + 1
        const isArmBlock = line.blockScope(open) === 'match' && line.kindAt(last) === 'CLOSE_CURLY'
        if (itemBegin < close && !isArmBlock && !isComment(last)) {
            if (line.allowsTrailingComma(open, itemBegin)) {
                const { end } = tokens[last]
                edits.replace(end, end, ',')
            }
        }
    }

    function endStatement(found: Statement): KeyEdit {
        const { block, last, hasSemicolon, kind } = found
        const semicolon = hasSemicolon ? nextSolid(last + 1) : last
        const closeIdx = nextSolid(semicolon + 1)
        const isLast = block !== -1 && closeOf(tokens, block) === closeIdx
        const isJump = JUMP_KINDS.has(kind)
        if (isLast && (isJump || (!hasSemicolon && isValue(found) && hasValue(block)))) {
            const outer = blockEnd(block)
            if (outer !== undefined) {
                if (isJump && !hasSemicolon) {
                    insertAfter(last, ';')
                }
                return leaveBlock(block, outer)
            }
        }
        if (!hasSemicolon && !found.isBlock) {
            insertAfter(last, ';')
        }
        const isSingleLine = isLast && !lineBreakBetween(block, closeIdx)
        const isItem = found.isBlock && ITEM_KINDS.has(kind) && lineBreakBetween(found.begin, last)
        if (!isSingleLine) {
            return beginLine(semicolon, line.indentAt(tokens[found.begin].begin), isItem)
        }
        const indent = line.indentAt(tokens[block].begin)
        edits.replace(tokens[block].end, tokens[block + 1].begin, line.newInnerLine(indent))
        const { end } = tokens[semicolon]
        const inner = line.newInnerLine(indent)
        const pos = edits.moved(end) + inner.length
        edits.replace(end, tokens[closeIdx].begin, inner + line.newLine(indent))
        return finishAt(pos)
    }

    /** Returns true if this is an expression that does nothing as a statement. */
    function isValue({ begin, last, kind, isBlock }: Statement): boolean {
        const outer = topLevel(tokens, begin, last + 1)
        const lastKind = line.kindAt(last)!
        if (
            isBlock ||
            VOID_KINDS.has(kind) ||
            outer.some(e => ASSIGN_KIND.test(line.kindAt(e)!)) ||
            ['QMARK', 'AWAIT'].includes(lastKind)
        ) {
            return false
        }
        const expr = parsePostfix(tokens, begin, last + 1, e => line.isStructLiteral(e))
        const group = expr?.groups.at(-1)
        if (!expr || !group || group.close !== last || line.kindAt(last) !== 'CLOSE_PAREN') {
            const macro = group && line.macroName(group.open)
            return macro === undefined || PURE_MACROS.includes(macro)
        }
        const macro = line.macroName(group.open)
        if (macro !== undefined) {
            return PURE_MACROS.includes(macro)
        }
        // constructors such as `Some(..)` are the only calls without an effect
        return !line.isCall(group.open) || /^\p{Lu}/u.test(line.textOf(group.open - 1))
    }

    /** Returns true if the value of the block that begins at this token is used. */
    function hasValue(open: number): boolean {
        const scope = line.blockScope(open) ?? ''
        if (VOID_SCOPES.includes(scope)) {
            return false
        }
        const parent = parentOf(open)
        const found = statementAt(parent.anchor, parent.block)
        if (!found) {
            return true
        }
        if (parent.anchor === open && found.kind === 'FN') {
            const kinds = topLevel(tokens, found.begin, open).map(e => line.kindAt(e))
            const where = kinds.indexOf('WHERE')
            return kinds.slice(0, where === -1 ? undefined : where).includes('THIN_ARROW')
        }
        const isArm = line.kindAt(open - 1) === 'FAT_ARROW'
        if (!found.isBlock || (parent.anchor !== open && !isArm)) {
            return true
        }
        const close = nextSolid(found.last + 1)
        const isLast = parent.block !== -1 && closeOf(tokens, parent.block) === close
        return isLast && hasValue(parent.block)
    }

    /** Finds the block around this one, and the token directly inside of it that leads here. */
    function parentOf(open: number): { block: number; anchor: number } {
        let anchor = open
        let block = openBefore(tokens, open)
        while (block !== -1 && !isStatementBlock(block)) {
            anchor = block
            block = openBefore(tokens, block)
        }
        return { block, anchor }
    }

    /** Returns the last token of what the block is part of, which `;` is added to if needed. */
    function blockEnd(open: number): number | undefined {
        if (line.kindAt(open - 1) === 'FAT_ARROW') {
            const close = closeOf(tokens, open)
            return line.kindAt(close + 1) === 'COMMA' ? close + 1 : close
        }
        const parent = parentOf(open)
        const found = statementAt(parent.anchor, parent.block)
        if (!found) {
            return undefined
        }
        if (found.hasSemicolon) {
            return nextSolid(found.last + 1)
        }
        if (!found.isBlock) {
            insertAfter(found.last, ';')
        }
        return found.last
    }

    function leaveBlock(open: number, last: number): KeyEdit {
        const isArm = line.kindAt(open - 1) === 'FAT_ARROW'
        const isMultiLine = lineBreakBetween(open, closeOf(tokens, open))
        const parent = parentOf(open)
        const begin = isArm ? open : (statementAt(parent.anchor, parent.block)?.begin ?? open)
        return beginLine(last, line.indentAt(tokens[begin].begin), isMultiLine && !isArm)
    }

    /** Begins a line after the given token, and optionally another before it. */
    function beginLine(last: number, indent: string, isSeparate: boolean): KeyEdit {
        let end = tokens[last].end
        let next = last + 1
        while (isComment(next) && !text.slice(end, tokens[next].begin).includes('\n')) {
            end = tokens[next].end
            next += 1
        }
        const gapEnd = tokens[next]?.begin ?? text.length
        const gap = text.slice(end, gapEnd)
        const count = gap.split('\n').length - 1
        const before = (isSeparate ? ctx.eol : '') + line.newLine(indent)
        const isEnd = next >= tokens.length || isClose(tokens[next])
        const gapIndent = count > 0 ? gap.slice(gap.lastIndexOf('\n') + 1) : indent
        let after = line.newLine(gapIndent)
        if (next >= tokens.length) {
            after = count > 0 ? ctx.eol : ''
        } else if (!isEnd && count > 1) {
            after = ctx.eol + after
        }
        const pos = edits.moved(end) + before.length
        edits.replace(end, gapEnd, before + after)
        return finishAt(pos)
    }

    function finishAt(pos: number): KeyEdit {
        return edits.finish({
            cursor: pos,
            skipsKey: true,
            skipsNext: NEW_LINE_KEYS,
            isRevertible: true,
        })
    }

    function insertAfter(idx: number, inserted: string) {
        const { end } = tokens[idx]
        edits.replace(end, end, inserted)
    }

    function nextSolid(idx: number): number {
        while (isComment(idx)) {
            idx += 1
        }
        return idx
    }

    function lineBreakBetween(begin: number, end: number): boolean {
        return text.slice(tokens[begin].begin, tokens[end].end).includes('\n')
    }
}
