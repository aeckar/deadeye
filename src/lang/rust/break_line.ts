//! Breaks long lines the same way as Rustfmt, as closely as is possible for unfinished code.
import {
    angleDepth,
    anglesEnd,
    Group,
    isOpenAngle,
    parsePostfix,
    Postfix,
    topLevel,
} from '@/lang/rust/expression'
import { OPERAND_KINDS } from '@/lang/rust/extract_target'
import { Edits, FORMAT_MACROS, Line, NEW_LINE_KEYS, REST, STRING_KINDS } from '@/lang/rust/line'
import rustLanguage from '@/lang/rust/syntax'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { closeOf, isClose, isOpen, openBefore } from '@/utils/brackets'

/** The maximum width of the fields of a nested struct literal on a single line. */
const STRUCT_WIDTH = 18

/** Keys that may continue a construct that is already on multiple lines. */
const CONTINUE_KEYS = ',.&|{)}]'

/** Keys that end an item in a list. */
const END_KEYS = ',)}]'

/** Contents of these are not formatted, or may not be Rust at all. */
const EXCLUDED_SCOPES: readonly string[] = [
    'macroRules',
    'macroArm',
    'macroArmParams',
    'procMacro',
    'useImport',
]

/** Blocks where each item is on its own line. */
const LIST_SCOPES: readonly string[] = [
    'struct',
    'enum',
    'enumEntryStruct',
    'structLiteral',
    'match',
]

const COMMENT_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['LINE_COMMENT', 'BLOCK_COMMENT'])

/** Tokens before the expression that an assignment or statement consists of. */
const ASSIGN_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'EQUALS',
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
])
const HEADER_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['IF', 'WHILE', 'MATCH'])
const PREFIX_KINDS: ReadonlySet<UnknownTokenKind> = new Set(['RETURN', 'BREAK', 'FAT_ARROW'])

/** Lines beginning with these are left for Rustfmt to break. */
const IGNORED_KINDS: ReadonlySet<UnknownTokenKind> = new Set([
    'FOR',
    'IMPL',
    'STRUCT',
    'ENUM',
    'TRAIT',
    'MOD',
    'TYPE',
    'USE',
    'WHERE',
    'EXTERN',
])

/** Returns how to break the line at the cursor, or `undefined` if it should be left as is. */
export function breakRustLine(ctx: KeyContext): KeyEdit | undefined {
    const { keyIn } = ctx
    if (keyIn.length !== 1 || keyIn === '\n' || keyIn === '\r') {
        return undefined
    }
    const line = Line.newInstance(ctx)
    if (!CONTINUE_KEYS.includes(keyIn) && !line.isTooLong && !ctx.isNested) {
        return undefined // avoid any further work for most keys
    }
    const { tokens, first, last, cursorIdx, cursor, string } = line
    if (!REST.test(line.text.slice(cursor, line.end)) || rustLanguage.idRule.isPart(keyIn)) {
        return undefined
    }
    if (!string && tokens[cursorIdx - 1]?.end > cursor) {
        return undefined // inside of another literal or comment
    }
    if (tokens.slice(first, last).some(e => e.isUnknown || COMMENT_KINDS.has(e.kind))) {
        return undefined
    }
    if (ctx.scopesAt(cursor).some(e => EXCLUDED_SCOPES.includes(e.kind))) {
        return undefined
    }
    const enclosing = openBefore(tokens, cursorIdx)
    if (line.macroName(enclosing) !== undefined && line.kindAt(enclosing) === 'OPEN_CURLY') {
        return undefined
    }
    const isLong = line.isTooLong || ctx.isNested
    if (string) {
        return isLong ? breakLongLine(line) : undefined
    }
    if (keyIn === ',' && line.length === ctx.limit) {
        // Rustfmt leaves space for another character if more items follow in the same line
        const packed = breakPackedLine(line)
        if (packed) {
            return packed
        }
    }
    if (line.isTooLong && END_KEYS.includes(keyIn)) {
        // the cursor is about to leave this line, so this is the last chance to break it
        return breakLongLine(line) ?? continueLine(line, enclosing)
    }
    return continueLine(line, enclosing) ?? (isLong ? breakLongLine(line) : undefined)
}

/** Returns the maximum length of a line, according to a `rustfmt.toml` file. */
export function readRustLimit(contents: string): number | undefined {
    const found = /^[ \t]*max_width[ \t]*=[ \t]*(\d+)/m.exec(contents)
    return found ? Number(found[1]) : undefined
}

// =============================================================================================
// Constructs already on multiple lines
// =============================================================================================

/** Applies regardless of the length of the line. */
function continueLine(line: Line, enclosing: number): KeyEdit | undefined {
    const { tokens, first, cursor, cursorIdx, ctx } = line
    const edits = Edits.newInstance(cursor)
    const prev = tokens[cursorIdx - 1]
    const isLineEnd = line.text.slice(cursor, line.end).trim() === ''
    const isBlank = line.text.slice(line.begin, cursor).trim() === ''
    const isNested = enclosing >= first // in brackets opened on this line
    if (!prev) {
        return undefined
    }
    switch (ctx.keyIn) {
        case ',':
            return isLineEnd ? nextItem() : undefined
        case ')':
        case ']':
        case '}':
            return isLineEnd ? leaveList() : undefined
        case '.':
            return isNested ? undefined : nextCall()
        case '&':
        case '|':
            return isNested ? undefined : nextCondition()
        case '{':
            return isLineEnd && !isNested ? beginBlock() : undefined
        default:
            return undefined
    }

    function nextItem(): KeyEdit | undefined {
        if (!isLastItem() || isBlank || prev.kind === ('COMMA' as string)) {
            return undefined
        }
        if (line.kindAt(enclosing - 1) === 'FAT_ARROW') {
            return leaveArm()
        }
        if (line.kindAt(enclosing) === 'OPEN_BRAC' && line.isPacked(enclosing, cursorIdx)) {
            return undefined
        }
        if (
            line.kindAt(enclosing) === 'OPEN_CURLY' &&
            !LIST_SCOPES.includes(line.blockScope(enclosing) ?? '')
        ) {
            return undefined
        }
        const items = line.itemsIn(enclosing, cursorIdx)
        if (
            items.length - 1 > line.lastSeparateItem(enclosing, cursorIdx) ||
            items.slice(1).some(([e]) => !line.endsLine(e - 1)) // already more than one per line
        ) {
            return undefined
        }
        if (isUnclosed(line, ...items.at(-1)!)) {
            return undefined
        }
        const indent = line.indentAt(tokens[enclosing + 1].begin)
        return edits
            .replace(cursor, cursor, ',' + line.newLine(indent), true)
            .finish({ skipsKey: true, skipsNext: NEW_LINE_KEYS })
    }

    /** Moves the cursor past the block of a match arm, since no comma is needed after it. */
    function leaveArm(): KeyEdit | undefined {
        const { end } = tokens[cursorIdx]
        const isLastArm = isClose(tokens[cursorIdx + 1])
        const text = isLastArm ? line.newLine(line.indentAt(end)) : ''
        const skipped = end - cursor + text.length
        return edits
            .replace(end, end, text)
            .finish({ skipsKey: true, skipsNext: isLastArm ? NEW_LINE_KEYS : '', skipped })
    }

    /** Moves the cursor past the block of a closure, along with the bracket after it. */
    function leaveClosure(): KeyEdit | undefined {
        const next = tokens[cursorIdx + 1]
        return next && line.text.slice(tokens[cursorIdx].end, next.end) === ctx.keyIn
            ? edits.finish({ skipsKey: true, skipped: next.end - cursor })
            : undefined
    }

    function leaveList(): KeyEdit | undefined {
        const close = tokens[cursorIdx]
        if (isLastItem() && line.kindAt(enclosing - 1) === 'CLOSE_CLOSURE_PARAMS') {
            return leaveClosure()
        }
        if (!isLastItem() || line.text[close.begin] !== ctx.keyIn) {
            return undefined
        }
        if (ctx.keyIn === '}') {
            const scope = line.blockScope(enclosing) ?? ''
            if (!LIST_SCOPES.includes(scope) || (scope === 'match' && !isBlank)) {
                return undefined
            }
        }
        if (close.begin - line.indentAt(close.begin).length !== lineBeginAt(close.begin)) {
            return undefined
        }
        const commas = topLevel(tokens, enclosing + 1, cursorIdx).filter(
            e => line.kindAt(e) === 'COMMA',
        )
        const itemBegin = (commas.at(-1) ?? enclosing) + 1
        const needsComma =
            itemBegin < cursorIdx && !isBlank && line.allowsTrailingComma(enclosing, itemBegin)
        const text = (needsComma ? ',' : '') + line.newLine(line.indentAt(close.begin))
        return edits
            .replace(prev.end, close.begin, text, true)
            .finish({ skipsKey: true, skipped: 1 }) // move past the bracket
    }

    function nextCall(): KeyEdit | undefined {
        if (prev.end !== cursor || !OPERAND_KINDS.has(prev.kind) || prev.begin < line.begin) {
            return undefined
        }
        if (prev.kind === ('INTEGER' as string)) {
            return undefined // may be a float
        }
        if (line.kindAt(first) === 'DOT') {
            return edits.replace(cursor, cursor, line.newLine(), true).finish()
        }
        let idx = cursorIdx - 1
        while (line.kindAt(idx) === 'QMARK') {
            idx -= 1
        }
        if (!isClose(tokens[idx])) {
            return undefined
        }
        const open = openBefore(tokens, idx)
        if (open === -1 || open >= first) {
            return undefined
        }
        // `a.b(` can only be continued if `.b(` begins its own line
        const begin = Token.indexFrom(tokens, lineBeginAt(tokens[open].begin))
        const isChain = topLevel(tokens, begin, open).some(e => line.kindAt(e) === 'DOT')
        if (isChain && line.kindAt(begin) !== 'DOT') {
            return undefined
        }
        return edits.replace(cursor, cursor, line.newLine(), true).finish()
    }

    function nextCondition(): KeyEdit | undefined {
        const isOperator = line.kindAt(first) === (ctx.keyIn === '&' ? 'AND_AND' : 'OR_OR')
        const operand = tokens[cursorIdx - 2]
        if (
            !isOperator ||
            cursorIdx - 2 <= first ||
            line.text.slice(prev.begin, cursor) !== ctx.keyIn ||
            !OPERAND_KINDS.has(operand.kind)
        ) {
            return undefined
        }
        return edits.replace(operand.end, prev.begin, line.newLine()).finish()
    }

    function beginBlock(): KeyEdit | undefined {
        if (!['DOT', 'AND_AND', 'OR_OR'].includes(line.kindAt(first) ?? '')) {
            return undefined
        }
        for (let idx = first - 1; idx > enclosing; --idx) {
            const kind = line.kindAt(idx)!
            if (HEADER_KINDS.has(kind)) {
                const indent = line.indentAt(tokens[idx].begin)
                return edits.replace(prev.end, cursor, line.newLine(indent), true).finish()
            }
            if (kind === 'SEMICOLON' || kind === 'CLOSE_CURLY') {
                return undefined
            }
        }
        return undefined
    }

    /** Returns true if the cursor is after the last item of a list with one item per line. */
    function isLastItem(): boolean {
        return (
            enclosing !== -1 &&
            enclosing < first &&
            enclosing + 1 < cursorIdx &&
            line.endsLine(enclosing) &&
            closeOf(tokens, enclosing) === cursorIdx
        )
    }

    function lineBeginAt(offset: number): number {
        return line.text.lastIndexOf('\n', offset - 1) + 1
    }
}

/** Returns true if the item ends inside of closure parameters or angle brackets. */
function isUnclosed({ tokens }: Line, begin: number, end: number): boolean {
    const item = tokens.slice(begin, end)
    const params = item.filter(e => e.kind.endsWith('_CLOSURE_PARAMS')).at(-1)
    if (params?.kind === ('OPEN_CLOSURE_PARAMS' as string)) {
        return true
    }
    let depth = 0
    for (let idx = begin; idx < end; ++idx) {
        if (tokens[idx].kind !== ('OPEN_ANGLE' as string) || isOpenAngle(tokens, idx)) {
            depth += angleDepth(tokens[idx])
        }
    }
    return depth > 0
}

// =============================================================================================
// Long lines
// =============================================================================================

/** Breaks the outermost construct in the line that would be broken by Rustfmt. */
function breakLongLine(line: Line): KeyEdit | undefined {
    const { tokens, first, last, cursor, cursorIdx, ctx } = line
    const edits = Edits.newInstance(cursor)
    if (line.string && line.string.begin < line.begin) {
        return line.isTooLong ? breakString(line, line.string) : undefined
    }

    // Undo moving the expression below `=`, unless the whole expression fits there
    const isMoved = ASSIGN_KINDS.has(line.kindAt(first - 1) ?? 'UNKNOWN') && first < cursorIdx
    let indent = isMoved ? line.indentAt(tokens[first - 1].begin) : line.indent
    const outer = topLevel(tokens, first, last)
    const packed = line.isTooLong ? breakPackedLine(line) : undefined
    if (packed) {
        return packed
    }
    const fn = outer.find(e => line.kindAt(e) === 'FN' && line.kindAt(e + 1) === 'ID')
    if (fn !== undefined) {
        return line.isTooLong ? breakSignature(fn) : undefined
    }
    if (outer.some(e => IGNORED_KINDS.has(tokens[e].kind))) {
        return undefined
    }

    // Find the expression
    let begin = first
    while (begin < last && isClose(tokens[begin])) {
        begin += 1 // `).foo()`
    }
    let marker: UnknownTokenKind | undefined
    let isHeader = false
    for (const idx of topLevel(tokens, begin, last)) {
        const { kind }: { kind: UnknownTokenKind } = tokens[idx]
        if (ASSIGN_KINDS.has(kind) || PREFIX_KINDS.has(kind) || HEADER_KINDS.has(kind)) {
            begin = idx + 1
            marker = kind
            isHeader ||= HEADER_KINDS.has(kind)
        }
    }
    if (marker === undefined && line.kindAt(begin + 1) === 'COLON') {
        const block = openBefore(tokens, begin)
        if (block !== -1 && line.isStructLiteral(block)) {
            begin += 2
        }
    }
    const isCondition = ['AND_AND', 'OR_OR'].includes(line.kindAt(begin) ?? '') && begin === first
    if (isCondition) {
        begin += 1
    }
    let end = begin
    for (const idx of topLevel(tokens, begin, last)) {
        const kind = line.kindAt(idx)!
        const isBlock = kind === 'OPEN_CURLY' && !line.isStructLiteral(idx)
        if (kind === 'SEMICOLON' || kind === 'COMMA' || (isBlock && isHeader)) {
            break
        }
        end = isOpen(tokens[idx]) ? last : idx + 1
    }
    if (begin >= end) {
        return undefined
    }
    const found = breakConditions() ?? breakExpression()
    if (!found) {
        return breakOnlyString()
    }
    return isMoved ? joinAssignment() : found

    function joinAssignment(): KeyEdit {
        return edits.replace(tokens[first - 1].end, tokens[first].begin, ' ').finish()
    }

    function breakSignature(fn: number): KeyEdit | undefined {
        let open = fn + 2
        if (line.kindAt(open) === 'OPEN_ANGLE') {
            open = anglesEnd(tokens, open, last)
        }
        return line.kindAt(open) === 'OPEN_PAREN' ? breakList(open, true) : undefined
    }

    function breakConditions(): KeyEdit | undefined {
        if (!line.isTooLong) {
            return undefined
        }
        const operators = topLevel(tokens, begin, end).filter(
            e =>
                ['AND_AND', 'OR_OR'].includes(line.kindAt(e)!) &&
                e > begin &&
                OPERAND_KINDS.has(tokens[e - 1].kind),
        )
        const alternatives = operators.filter(e => line.kindAt(e) === 'OR_OR')
        const pool = alternatives.length > 0 ? alternatives : operators
        if (pool.length === 0) {
            return undefined
        }
        for (const idx of pool) {
            const text = isCondition ? line.newLine(indent) : line.newInnerLine(indent)
            edits.replace(line.gapBefore(idx), tokens[idx].begin, text)
        }
        moveBlock()
        return edits.finish()
    }

    function breakExpression(): KeyEdit | undefined {
        const expr = parsePostfix(tokens, begin, end, e => line.isStructLiteral(e))
        if (!expr) {
            return undefined
        }
        if (expr.closureParamsEnd !== undefined) {
            if (!line.isTooLong) {
                return undefined
            }
            return breakClosure(expr.closureParamsEnd, end) ? edits.finish() : undefined
        }
        const { groups } = expr
        const isContinued = line.kindAt(begin) === 'DOT' && marker === undefined
        const dots = expr.dots.filter(e => e > begin)
        const exprBegin = tokens[begin].begin
        const isAtEnd = cursor >= tokens[end - 1].end
        const hasNextCall = ctx.keyIn === '.' && isAtEnd
        const lastGroup = groups.filter(e => e.open > (dots.at(-1) ?? -1)).at(-1)
        const isLong = lastGroup !== undefined && !hasNextCall && hasLongContents(lastGroup)
        const rootGroup = groups.filter(e => e.open < (dots[0] ?? (hasNextCall ? end : -1))).at(-1)
        const isRootLong = rootGroup !== undefined && hasLongContents(rootGroup)
        const callCount = dots.length + (hasNextCall ? 1 : 0)
        const width = tokens[end - 1].end - exprBegin
        if (!line.isTooLong && !isLong && !(callCount > 1 && width > line.short)) {
            return undefined // nested expression that is short enough
        }

        // Prefer putting the whole expression in its own line
        const isAssignment = marker !== undefined && ASSIGN_KINDS.has(marker) && !isHeader
        if (
            (isAssignment || marker === 'FAT_ARROW') &&
            !isLong &&
            !isRootLong &&
            line.isTooLong &&
            !groups.some(e => line.kindAt(e.open) === 'OPEN_CURLY') &&
            line.kindAt(begin) !== 'OPEN_BRAC' &&
            !STRING_KINDS.has(tokens[begin].kind) &&
            (callCount < 2 || width <= line.short) &&
            fitsInNextLine()
        ) {
            if (isAssignment) {
                const gap = line.gapBefore(begin)
                return edits.replace(gap, exprBegin, line.newInnerLine(indent)).finish()
            }
            encloseInBlock(line.gapBefore(begin), exprBegin, tokens[end - 1].end)
            return edits.finish()
        }
        if (isRootLong && !isLong && callCount > 0) {
            // `foo(\n    a,\n)\n.bar()`
            if (!breakGroup(rootGroup)) {
                return undefined
            }
            breakBefore(dots, line.newLine(indent))
            return edits.finish()
        }
        if (isLong || callCount === 0) {
            const prefix = tokens[dots.at(-1) ?? begin].begin - exprBegin
            if (callCount < 2 || prefix <= line.short) {
                if (isContinued && callCount === 0) {
                    joinChain()
                }
                return lastGroup && breakGroup(lastGroup) ? edits.finish() : undefined
            }
        }
        const chain = [...dots]
        if (begin === first && !isContinued && !isMoved) {
            // a short name keeps its first call, as in `self.foo()\n    .bar()`
            while (
                chain.length > 0 &&
                tokens[chain[0]].begin - exprBegin <= ctx.indent.length &&
                (chain.length > 1 || hasNextCall)
            ) {
                chain.shift()
            }
        }
        const text = isContinued ? line.newLine(indent) : line.newInnerLine(indent)
        breakBefore(chain, text)
        if (hasNextCall && chain.length === 0) {
            edits.replace(cursor, cursor, text, true)
        }
        moveBlock()
        return edits.finish()

        /** Puts a short chain back on one line if the arguments of its last call are broken. */
        function joinChain() {
            const breaks = [first]
            let root = first
            while (line.kindAt(root) === 'DOT') {
                root = line.firstInLine(root - 1)
                breaks.unshift(root)
            }
            breaks.shift() // the first line is kept
            if (isClose(tokens[root]) || openBefore(tokens, first) >= root) {
                return
            }
            const marker = topLevel(tokens, root, first).filter(e => {
                const kind = line.kindAt(e)!
                return ASSIGN_KINDS.has(kind) || PREFIX_KINDS.has(kind) || HEADER_KINDS.has(kind)
            })
            const chainBegin = tokens[(marker.at(-1) ?? root - 1) + 1].begin
            const chain = line.text.slice(chainBegin, tokens[first].begin)
            const width = chain.replace(/\s*\n\s*/g, '').length
            const rootBegin = tokens[root].begin
            const rootIndent = line.indentAt(rootBegin)
            const call = tokens[lastGroup!.open].end - tokens[first].begin
            const length = rootIndent.length + chainBegin - rootBegin + width + call
            if ((breaks.length > 1 && width > line.short) || length > ctx.limit!) {
                return
            }
            indent = rootIndent
            breakBefore(breaks, '')
        }

        function fitsInNextLine(): boolean {
            const indent = line.indent.length + ctx.indent.length
            const rest = line.end - exprBegin + line.keyWidth
            return indent < exprBegin - line.begin && indent + rest <= ctx.limit!
        }
    }

    function breakOnlyString(): KeyEdit | undefined {
        const tok = line.string ?? tokens[end - 1]
        const isOnly = line.string !== undefined || begin === end - 1
        return line.isTooLong && isOnly && STRING_KINDS.has(tok.kind)
            ? breakString(line, tok)
            : undefined
    }

    function breakBefore(pool: readonly number[], text: string) {
        for (const idx of pool) {
            edits.replace(line.gapBefore(idx), tokens[idx].begin, text)
        }
    }

    /** Moves the `{` of an `if`, `while` or `match` expression to its own line. */
    function moveBlock() {
        if (isHeader && line.kindAt(end) === 'OPEN_CURLY' && end < last) {
            edits.replace(
                Math.max(tokens[end - 1].end, cursor),
                tokens[end].begin,
                line.newLine(indent),
            )
        }
    }

    function hasLongContents({ open, close }: Group): boolean {
        if (open + 1 === close || open + 1 >= last) {
            return false
        }
        const contentBegin = tokens[open].end
        const contentEnd = close === -1 ? line.end : tokens[close].begin
        const hasCursor = cursor >= contentBegin && cursor <= contentEnd
        const width =
            line.text.slice(contentBegin, contentEnd).trim().length +
            (hasCursor ? line.keyWidth : 0)
        if (!line.isTooLong && line.isPacked(open, close === -1 ? last : close)) {
            return false
        }
        return width > (line.isStructLiteral(open) ? STRUCT_WIDTH : line.short)
    }

    function breakGroup({ open }: Group): boolean {
        return addListBreaks(open, false)
    }

    function breakList(open: number, isType: boolean): KeyEdit | undefined {
        return addListBreaks(open, isType) ? edits.finish() : undefined
    }

    /** Puts each item on its own line. Returns false if this is not possible. */
    function addListBreaks(open: number, isType: boolean): boolean {
        const close = closeOf(tokens, open, last)
        const contentsEnd = close === -1 ? last : close
        if (open + 1 >= contentsEnd) {
            return false
        }
        const kind = line.kindAt(open)
        const macro = line.macroName(open)
        if (macro !== undefined && kind === 'OPEN_CURLY') {
            return false
        }
        const commas = topLevel(tokens, open + 1, contentsEnd).filter(
            e => line.kindAt(e) === 'COMMA',
        )
        if (commas.length === 0 && kind === 'OPEN_PAREN' && !line.isCall(open) && !macro) {
            return false // `(a + b)`
        }
        if (kind === 'OPEN_BRAC' && OPERAND_KINDS.has(line.kindAt(open - 1) ?? 'UNKNOWN')) {
            return false // `a[b]`
        }
        const itemBegin = (commas.at(-1) ?? open) + 1
        if (!isType && kind !== 'OPEN_CURLY' && itemBegin < contentsEnd) {
            const item = parsePostfix(tokens, itemBegin, contentsEnd, e => line.isStructLiteral(e))
            if (item?.closureParamsEnd !== undefined && macro === undefined) {
                return breakClosure(item.closureParamsEnd, contentsEnd)
            }
            const isOnlyItem = commas.length === 0 && (FORMAT_MACROS.get(macro ?? '') ?? 0) === 0
            if (isOnlyItem && item && breakOnlyItem(item, contentsEnd)) {
                return true
            }
        }
        let lastSeparate = line.lastSeparateItem(open, contentsEnd)
        if (!isType && line.isPacked(open, contentsEnd)) {
            lastSeparate = -1
        }
        edits.replace(tokens[open].end, tokens[open + 1].begin, line.newInnerLine(indent))
        commas.forEach((comma, idx) => {
            if (idx > lastSeparate) {
                return
            }
            const { end } = tokens[comma]
            if (comma + 1 < contentsEnd) {
                edits.replace(end, tokens[comma + 1].begin, line.newInnerLine(indent))
            } else if (cursor >= end && (close === -1 || cursor <= tokens[close].begin)) {
                edits.replace(end, cursor, line.newInnerLine(indent), true) // next item is still empty
            }
        })
        if (close !== -1) {
            const closeBegin = tokens[close].begin
            const isInside = cursor <= closeBegin
            const contentEnd = tokens[close - 1].end
            const needsComma =
                !isInside && itemBegin < contentsEnd && line.allowsTrailingComma(open, itemBegin)
            edits.replace(
                isInside ? Math.max(contentEnd, cursor) : contentEnd,
                closeBegin,
                (needsComma ? ',' : '') + line.newLine(indent),
            )
        }
        return true
    }

    /** Breaks the contents of an item such as `Some(foo(` while keeping its brackets together. */
    function breakOnlyItem({ dots, groups }: Postfix, itemEnd: number): boolean {
        const inner = groups.at(-1)
        if (dots.length > 0 || !inner) {
            return false
        }
        const innerEnd = inner.close === -1 ? itemEnd : inner.close + 1
        return innerEnd === itemEnd && addListBreaks(inner.open, false)
    }

    /** Puts the body of a closure on its own line. */
    function breakClosure(paramsEnd: number, bodyEnd: number): boolean {
        const body = paramsEnd + 1
        const kind = line.kindAt(body)
        if (kind === 'THIN_ARROW' || body >= bodyEnd) {
            return false
        }
        if (kind === 'OPEN_CURLY') {
            const close = closeOf(tokens, body, bodyEnd)
            if (body + 1 >= bodyEnd || body + 1 === close) {
                return false
            }
            edits.replace(tokens[body].end, tokens[body + 1].begin, line.newInnerLine(indent))
            if (close !== -1) {
                const isInside = cursor <= tokens[close].begin
                const begin = tokens[close - 1].end
                edits.replace(
                    isInside ? Math.max(begin, cursor) : begin,
                    tokens[close].begin,
                    line.newLine(indent),
                )
            }
            return true
        }
        encloseInBlock(tokens[paramsEnd].end, tokens[body].begin, tokens[bodyEnd - 1].end)
        return true
    }

    /** Adds curly braces around the given text, and puts it on its own line. */
    function encloseInBlock(gapBegin: number, begin: number, end: number) {
        edits.replace(gapBegin, begin, ' {' + line.newInnerLine(indent))
        const next = tokens[Token.indexFrom(tokens, end)]
        const isInside = cursor > end && cursor <= (next?.begin ?? line.end)
        const blockEnd = isInside ? cursor : end
        edits.replace(blockEnd, blockEnd, line.newLine(indent) + '}')
    }
}

/** Moves the last item to the next line, if it is in a list with as many items as fit in a line. */
function breakPackedLine(line: Line): KeyEdit | undefined {
    const { tokens, first, cursor, cursorIdx } = line
    const open = openBefore(tokens, first)
    if (open === -1) {
        return undefined
    }
    const items = line.itemsIn(open, cursorIdx)
    const isPacked =
        line.isPacked(open, cursorIdx) || items.length - 1 > line.lastSeparateItem(open, cursorIdx)
    const [itemBegin] = items.at(-1)!
    if (!isPacked || itemBegin <= first || itemBegin >= cursorIdx) {
        return undefined
    }
    return Edits.newInstance(cursor)
        .replace(tokens[itemBegin - 1].end, tokens[itemBegin].begin, line.newLine())
        .finish()
}

/** Continues a string literal in the next line using `\`, which excludes the line break from it. */
function breakString(line: Line, tok: Token): KeyEdit | undefined {
    const { text, cursor, ctx } = line
    const isContinued = tok.begin < line.begin
    const contentBegin = isContinued
        ? line.begin + line.indent.length
        : text.indexOf('"', tok.begin) + 1
    const contentEnd = tok.end - 1
    const maxEnd = Math.min(contentEnd, cursor, line.begin + ctx.limit! - '\\'.length)
    for (let pos = maxEnd; pos > contentBegin; --pos) {
        // a space after `\` would be lost
        const next = pos === cursor ? ctx.keyIn : text[pos]
        if (text[pos - 1] === ' ' && next !== ' ' && next !== '"') {
            const indent = isContinued ? line.indent : ' '.repeat(contentBegin - line.begin)
            return Edits.newInstance(cursor)
                .replace(pos, pos, '\\' + line.newLine(indent), true)
                .finish()
        }
    }
    return undefined
}
