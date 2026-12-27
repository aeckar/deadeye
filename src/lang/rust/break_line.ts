//! Breaks long lines the same way as Rustfmt, as closely as is possible for unfinished code.
import { endRustStatement } from '@/lang/rust/end_statement'
import { Group, parsePostfix, Postfix } from '@/lang/rust/expression'
import rustGrammar, { LIST_SCOPES, MACRO_SCOPES } from '@/lang/rust/grammar'
import { RustLine, STRING_KINDS } from '@/lang/rust/line'
import rustLanguage from '@/lang/rust/syntax'
import { KeyContext, KeyEdit } from '@/schema/key_edits'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import { closeOf, isClose, isOpen, openBefore } from '@/utils/brackets'
import { Edits, NEW_LINE_KEYS, REST } from '@/utils/line'
import { List } from '@/utils/list_keys'

/** The maximum width of the fields of a nested struct literal on a single line. */
const STRUCT_WIDTH = 18

/** Keys that may continue a construct that is already on multiple lines. */
const CONTINUE_KEYS = ',.&|{)}]'

/** Keys that end an item in a list. */
const END_KEYS = ',)}]'

/** Contents of these are not formatted, or may not be Rust at all. */
const EXCLUDED_SCOPES: readonly string[] = [...MACRO_SCOPES, 'useImport']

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
    const line = RustLine.newInstance(ctx)
    // begins the next item after another space, or ends the list on a blank line
    const isRepeatedSpace = keyIn === ' ' && /\s/.test(ctx.text[ctx.cursor - 1] ?? '')
    if (!CONTINUE_KEYS.includes(keyIn) && !isRepeatedSpace && !line.isTooLong && !ctx.isNested) {
        return undefined // avoid any further work for most keys
    }
    const { tokens, firstIdx, lastIdx, cursorIdx, cursor, string } = line
    if (!REST.test(line.text.slice(cursor, line.end)) || rustLanguage.idRule.isPart(keyIn)) {
        return undefined
    }
    if (!string && tokens[cursorIdx - 1]?.end > cursor) {
        return undefined // inside of another literal or comment
    }
    if (tokens.slice(firstIdx, lastIdx).some(e => e.isUnknown || COMMENT_KINDS.has(e.kind))) {
        return undefined
    }
    if (ctx.scopesAt(cursor).some(e => EXCLUDED_SCOPES.includes(e.kind))) {
        return undefined
    }
    const enclosingIdx = openBefore(tokens, cursorIdx)
    if (line.macroName(enclosingIdx) !== undefined && line.kindAt(enclosingIdx) === 'OPEN_CURLY') {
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
        return breakLongLine(line) ?? continueLine(line, enclosingIdx, ctx)
    }
    return continueLine(line, enclosingIdx, ctx) ?? (isLong ? breakLongLine(line) : undefined)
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
function continueLine(line: RustLine, enclosingIdx: number, ctx: KeyContext): KeyEdit | undefined {
    const { tokens, firstIdx, cursor, cursorIdx, keyIn } = line
    const edits = Edits.newInstance(cursor)
    const prev = tokens[cursorIdx - 1]
    const isLineEnd = line.text.slice(cursor, line.end).trim() === ''
    const isNested = enclosingIdx >= firstIdx // in brackets opened on this line
    if (!prev) {
        return undefined
    }
    switch (keyIn) {
        case ',':
        case ' ':
        case ')':
        case ']':
        case '}': {
            const list = List.atCursor(line, enclosingIdx)
            return list && continueRustList(line, list, ctx)
        }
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

    function nextCall(): KeyEdit | undefined {
        if (
            prev.end !== cursor ||
            !rustGrammar.operandKinds.has(prev.kind) ||
            prev.begin < line.begin
        ) {
            return undefined
        }
        if (prev.kind === ('INTEGER' as string)) {
            return undefined // may be a float
        }
        if (line.kindAt(firstIdx) === 'DOT') {
            return edits.replace(cursor, cursor, line.newLine(), true).finish()
        }
        let idx = cursorIdx - 1
        while (line.kindAt(idx) === 'QMARK') {
            idx -= 1
        }
        if (!isClose(tokens[idx])) {
            return undefined
        }
        const openIdx = openBefore(tokens, idx)
        if (openIdx === -1 || openIdx >= firstIdx) {
            return undefined
        }
        // `a.b(` can only be continued if `.b(` begins its own line
        const startIdx = Token.indexFrom(tokens, lineBeginAt(tokens[openIdx].begin))
        const isChain = line.topLevel(startIdx, openIdx).some(e => line.kindAt(e) === 'DOT')
        if (isChain && line.kindAt(startIdx) !== 'DOT') {
            return undefined
        }
        return edits.replace(cursor, cursor, line.newLine(), true).finish()
    }

    function nextCondition(): KeyEdit | undefined {
        const isOperator = line.kindAt(firstIdx) === (keyIn === '&' ? 'AND_AND' : 'OR_OR')
        const operand = tokens[cursorIdx - 2]
        if (
            !isOperator ||
            cursorIdx - 2 <= firstIdx ||
            line.text.slice(prev.begin, cursor) !== keyIn ||
            !rustGrammar.operandKinds.has(operand.kind)
        ) {
            return undefined
        }
        return edits.replace(operand.end, prev.begin, line.newLine()).finish()
    }

    function beginBlock(): KeyEdit | undefined {
        if (!['DOT', 'AND_AND', 'OR_OR'].includes(line.kindAt(firstIdx) ?? '')) {
            return undefined
        }
        for (let idx = firstIdx - 1; idx > enclosingIdx; --idx) {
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

    function lineBeginAt(offset: number): number {
        return line.text.lastIndexOf('\n', offset - 1) + 1
    }
}

/** Handles blocks and macros in lists, and otherwise does the same as in any language. */
function continueRustList(line: RustLine, list: List, ctx: KeyContext): KeyEdit | undefined {
    const { tokens, cursor, cursorIdx, keyIn } = line
    const { openIdx, isBlank } = list
    const isClosure = line.kindAt(openIdx - 1) === 'CLOSE_CLOSURE_PARAMS'
    const isArm = line.kindAt(openIdx - 1) === 'FAT_ARROW'
    const isCurly = line.kindAt(openIdx) === 'OPEN_CURLY'
    const scope = isCurly ? (line.blockScope(openIdx) ?? '') : ''
    if (keyIn === ',' || (keyIn === ' ' && !isBlank)) {
        return keyIn === ',' || list.isAfterSpace ? nextItem() : undefined
    }
    return keyIn === ' ' ? endList() : leaveList(keyIn)

    function nextItem(): KeyEdit | undefined {
        if (isArm) {
            return isBlank || line.kindAt(cursorIdx - 1) === 'COMMA' ? undefined : leaveArm()
        }
        const isPackedArray =
            line.kindAt(openIdx) === 'OPEN_BRAC' && line.isPacked(openIdx, cursorIdx)
        const commas = line.itemsIn(openIdx, cursorIdx).length - 1
        return isPackedArray ||
            (isCurly && !LIST_SCOPES.includes(scope)) ||
            commas > line.lastSeparateItem(openIdx, cursorIdx)
            ? undefined
            : list.nextItem()
    }

    /** Does the same as `;` on the last line of a list, if the statement can be ended there. */
    function endList(): KeyEdit | undefined {
        if (!list.isAfterItem || isClosure) {
            return undefined
        }
        const left = leaveList(line.textOf(cursorIdx))
        // the parameters of a function are followed by its return type or body
        if (!left || ctx.scopesAt(cursor).some(e => e.kind === 'fnParams')) {
            return left
        }
        const ended = endRustStatement({ ...ctx, keyIn: ';', isRepeated: false })
        return ended ? { ...ended, isRevertible: false } : left // only `;` can be typed again
    }

    /** Moves the cursor past the block of a match arm, since no comma is needed after it. */
    function leaveArm(): KeyEdit {
        const { end } = tokens[cursorIdx]
        const isLastArm = isClose(tokens[cursorIdx + 1])
        const text = isLastArm ? line.newLine(line.indentAt(end)) : ''
        const skipped = end - cursor + text.length
        return Edits.newInstance(cursor)
            .replace(list.itemEnd, cursor, '', true)
            .replace(end, end, text)
            .finish({ skipsKey: true, skipsNext: isLastArm ? NEW_LINE_KEYS : '', skipped })
    }

    function leaveList(closer: string): KeyEdit | undefined {
        if (isClosure) {
            return leaveClosure()
        }
        if (closer === '}' && (!LIST_SCOPES.includes(scope) || (scope === 'match' && !isBlank))) {
            return undefined
        }
        return list.leave(closer, e => line.allowsTrailingComma(openIdx, e))
    }

    /** Moves the cursor past the block of a closure, along with the bracket after it. */
    function leaveClosure(): KeyEdit | undefined {
        const next = tokens[cursorIdx + 1]
        return next && line.text.slice(tokens[cursorIdx].end, next.end) === keyIn
            ? Edits.newInstance(cursor).finish({ skipsKey: true, skipped: next.end - cursor })
            : undefined
    }
}

// =============================================================================================
// Long lines
// =============================================================================================

/** Breaks the outermost construct in the line that would be broken by Rustfmt. */
function breakLongLine(line: RustLine): KeyEdit | undefined {
    const { tokens, firstIdx, lastIdx, cursor, cursorIdx } = line
    const edits = Edits.newInstance(cursor)
    if (line.string && line.string.begin < line.begin) {
        return line.isTooLong ? breakString(line, line.string) : undefined
    }

    // Undo moving the expression below `=`, unless the whole expression fits there
    const isMoved = ASSIGN_KINDS.has(line.kindAt(firstIdx - 1) ?? 'UNKNOWN') && firstIdx < cursorIdx
    let indent = isMoved ? line.indentAt(tokens[firstIdx - 1].begin) : line.indent
    const outer = line.topLevel(firstIdx, lastIdx)
    const packed = line.isTooLong ? breakPackedLine(line) : undefined
    if (packed) {
        return packed
    }
    const fnIdx = outer.find(e => line.kindAt(e) === 'FN' && line.kindAt(e + 1) === 'ID')
    if (fnIdx !== undefined) {
        return line.isTooLong ? breakSignature(fnIdx) : undefined
    }
    if (outer.some(e => IGNORED_KINDS.has(tokens[e].kind))) {
        return undefined
    }

    // Find the expression
    let startIdx = firstIdx
    while (startIdx < lastIdx && isClose(tokens[startIdx])) {
        startIdx += 1 // `).foo()`
    }
    let marker: UnknownTokenKind | null = null
    let isHeader = false
    for (const idx of line.topLevel(startIdx, lastIdx)) {
        const { kind }: { kind: UnknownTokenKind } = tokens[idx]
        if (ASSIGN_KINDS.has(kind) || PREFIX_KINDS.has(kind) || HEADER_KINDS.has(kind)) {
            startIdx = idx + 1
            marker = kind
            isHeader ||= HEADER_KINDS.has(kind)
        }
    }
    if (marker === null && line.kindAt(startIdx + 1) === 'COLON') {
        const blockIdx = openBefore(tokens, startIdx)
        if (blockIdx !== -1 && line.isStructLiteral(blockIdx)) {
            startIdx += 2
        }
    }
    const isCondition =
        ['AND_AND', 'OR_OR'].includes(line.kindAt(startIdx) ?? '') && startIdx === firstIdx
    if (isCondition) {
        startIdx += 1
    }
    let endIdx = startIdx
    for (const idx of line.topLevel(startIdx, lastIdx)) {
        const kind = line.kindAt(idx)!
        const isBlock = kind === 'OPEN_CURLY' && !line.isStructLiteral(idx)
        if (kind === 'SEMICOLON' || kind === 'COMMA' || (isBlock && isHeader)) {
            break
        }
        endIdx = isOpen(tokens[idx]) ? lastIdx : idx + 1
    }
    if (startIdx >= endIdx) {
        return undefined
    }
    const found = breakConditions() ?? breakExpression()
    if (!found) {
        return breakOnlyString()
    }
    return isMoved ? joinAssignment() : found

    function joinAssignment(): KeyEdit {
        return edits.replace(tokens[firstIdx - 1].end, tokens[firstIdx].begin, ' ').finish()
    }

    function breakSignature(fnIdx: number): KeyEdit | undefined {
        let openIdx = fnIdx + 2
        if (line.kindAt(openIdx) === 'OPEN_ANGLE') {
            openIdx = rustGrammar.anglesEnd(tokens, openIdx, lastIdx)
        }
        return line.kindAt(openIdx) === 'OPEN_PAREN' ? breakList(openIdx, true) : undefined
    }

    function breakConditions(): KeyEdit | undefined {
        if (!line.isTooLong) {
            return undefined
        }
        const operators = line
            .topLevel(startIdx, endIdx)
            .filter(
                e =>
                    ['AND_AND', 'OR_OR'].includes(line.kindAt(e)!) &&
                    e > startIdx &&
                    rustGrammar.operandKinds.has(tokens[e - 1].kind),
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
        const expr = parsePostfix(tokens, startIdx, endIdx, e => line.isStructLiteral(e))
        if (!expr) {
            return undefined
        }
        if (expr.closureParamsEndIdx !== undefined) {
            if (!line.isTooLong) {
                return undefined
            }
            return breakClosure(expr.closureParamsEndIdx, endIdx) ? edits.finish() : undefined
        }
        const { groups } = expr
        const isContinued = line.kindAt(startIdx) === 'DOT' && marker === null
        const dots = expr.dots.filter(e => e > startIdx)
        const exprBegin = tokens[startIdx].begin
        const isAtEnd = cursor >= tokens[endIdx - 1].end
        const hasNextCall = line.keyIn === '.' && isAtEnd
        const lastGroup = groups.filter(e => e.openIdx > (dots.at(-1) ?? -1)).at(-1)
        const isLong = lastGroup !== undefined && !hasNextCall && hasLongContents(lastGroup)
        const rootGroup = groups
            .filter(e => e.openIdx < (dots[0] ?? (hasNextCall ? endIdx : -1)))
            .at(-1)
        const isRootLong = rootGroup !== undefined && hasLongContents(rootGroup)
        const callCount = dots.length + (hasNextCall ? 1 : 0)
        const width = tokens[endIdx - 1].end - exprBegin
        if (!line.isTooLong && !isLong && !(callCount > 1 && width > line.short)) {
            return undefined // nested expression that is short enough
        }

        // Prefer putting the whole expression in its own line
        const isAssignment = marker !== null && ASSIGN_KINDS.has(marker) && !isHeader
        if (
            (isAssignment || marker === 'FAT_ARROW') &&
            !isLong &&
            !isRootLong &&
            line.isTooLong &&
            !groups.some(e => line.kindAt(e.openIdx) === 'OPEN_CURLY') &&
            line.kindAt(startIdx) !== 'OPEN_BRAC' &&
            !STRING_KINDS.has(tokens[startIdx].kind) &&
            (callCount < 2 || width <= line.short) &&
            fitsInNextLine()
        ) {
            if (isAssignment) {
                const gap = line.gapBefore(startIdx)
                return edits.replace(gap, exprBegin, line.newInnerLine(indent)).finish()
            }
            encloseInBlock(line.gapBefore(startIdx), exprBegin, tokens[endIdx - 1].end)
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
            const prefix = tokens[dots.at(-1) ?? startIdx].begin - exprBegin
            if (callCount < 2 || prefix <= line.short) {
                if (isContinued && lastGroup && callCount === 0) {
                    joinChain()
                }
                return lastGroup && breakGroup(lastGroup) ? edits.finish() : undefined
            }
        }
        const chain = [...dots]
        if (startIdx === firstIdx && !isContinued && !isMoved) {
            // a short name keeps its first call, as in `self.foo()\n    .bar()`
            while (
                chain.length > 0 &&
                tokens[chain[0]].begin - exprBegin <= line.innerIndent.length &&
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
            const breaks = [firstIdx]
            let rootIdx = firstIdx
            while (line.kindAt(rootIdx) === 'DOT') {
                rootIdx = line.firstInLine(rootIdx - 1)
                breaks.unshift(rootIdx)
            }
            breaks.shift() // the first line is kept
            if (isClose(tokens[rootIdx]) || openBefore(tokens, firstIdx) >= rootIdx) {
                return
            }
            const marker = line.topLevel(rootIdx, firstIdx).filter(e => {
                const kind = line.kindAt(e)!
                return ASSIGN_KINDS.has(kind) || PREFIX_KINDS.has(kind) || HEADER_KINDS.has(kind)
            })
            const chainBegin = tokens[(marker.at(-1) ?? rootIdx - 1) + 1].begin
            const chain = line.text.slice(chainBegin, tokens[firstIdx].begin)
            const width = chain.replace(/\s*\n\s*/g, '').length
            const rootBegin = tokens[rootIdx].begin
            const rootIndent = line.indentAt(rootBegin)
            const call = tokens[lastGroup!.openIdx].end - tokens[firstIdx].begin
            const length = rootIndent.length + chainBegin - rootBegin + width + call
            if ((breaks.length > 1 && width > line.short) || length > line.limit!) {
                return
            }
            indent = rootIndent
            breakBefore(breaks, '')
        }

        function fitsInNextLine(): boolean {
            const indent = line.indent.length + line.innerIndent.length
            const rest = line.end - exprBegin + line.keyWidth
            return indent < exprBegin - line.begin && indent + rest <= line.limit!
        }
    }

    function breakOnlyString(): KeyEdit | undefined {
        const tok = line.string ?? tokens[endIdx - 1]
        const isOnly = line.string !== null || startIdx === endIdx - 1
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
        if (isHeader && line.kindAt(endIdx) === 'OPEN_CURLY' && endIdx < lastIdx) {
            edits.replace(
                Math.max(tokens[endIdx - 1].end, cursor),
                tokens[endIdx].begin,
                line.newLine(indent),
            )
        }
    }

    function hasLongContents({ openIdx, closeIdx }: Group): boolean {
        if (openIdx + 1 === closeIdx || openIdx + 1 >= lastIdx) {
            return false
        }
        const contentBegin = tokens[openIdx].end
        const contentEnd = closeIdx === -1 ? line.end : tokens[closeIdx].begin
        const hasCursor = cursor >= contentBegin && cursor <= contentEnd
        const width =
            line.text.slice(contentBegin, contentEnd).trim().length +
            (hasCursor ? line.keyWidth : 0)
        if (!line.isTooLong && line.isPacked(openIdx, closeIdx === -1 ? lastIdx : closeIdx)) {
            return false
        }
        return width > (line.isStructLiteral(openIdx) ? STRUCT_WIDTH : line.short)
    }

    function breakGroup({ openIdx }: Group): boolean {
        return addListBreaks(openIdx, false)
    }

    function breakList(openIdx: number, isType: boolean): KeyEdit | undefined {
        return addListBreaks(openIdx, isType) ? edits.finish() : undefined
    }

    /** Puts each item on its own line. Returns false if this is not possible. */
    function addListBreaks(openIdx: number, isType: boolean): boolean {
        const closeIdx = closeOf(tokens, openIdx, lastIdx)
        const contentsEndIdx = closeIdx === -1 ? lastIdx : closeIdx
        if (openIdx + 1 >= contentsEndIdx) {
            return false
        }
        const kind = line.kindAt(openIdx)
        const macro = line.macroName(openIdx)
        if (macro !== undefined && kind === 'OPEN_CURLY') {
            return false
        }
        const commas = line
            .topLevel(openIdx + 1, contentsEndIdx)
            .filter(e => line.kindAt(e) === 'COMMA')
        if (
            commas.length === 0 &&
            kind === 'OPEN_PAREN' &&
            !line.isCall(openIdx) &&
            macro === undefined
        ) {
            return false // `(a + b)`
        }
        if (
            kind === 'OPEN_BRAC' &&
            rustGrammar.operandKinds.has(line.kindAt(openIdx - 1) ?? 'UNKNOWN')
        ) {
            return false // `a[b]`
        }
        const itemStartIdx = (commas.at(-1) ?? openIdx) + 1
        if (!isType && kind !== 'OPEN_CURLY' && itemStartIdx < contentsEndIdx) {
            const item = parsePostfix(tokens, itemStartIdx, contentsEndIdx, e =>
                line.isStructLiteral(e),
            )
            if (item?.closureParamsEndIdx !== undefined && macro === undefined) {
                return breakClosure(item.closureParamsEndIdx, contentsEndIdx)
            }
            const isOnlyItem = commas.length === 0 && (line.formatIdx(openIdx) ?? 0) === 0
            if (isOnlyItem && item && breakOnlyItem(item, contentsEndIdx)) {
                return true
            }
        }
        let lastSeparateIdx = line.lastSeparateItem(openIdx, contentsEndIdx)
        if (!isType && line.isPacked(openIdx, contentsEndIdx)) {
            lastSeparateIdx = -1
        }
        edits.replace(tokens[openIdx].end, tokens[openIdx + 1].begin, line.newInnerLine(indent))
        for (const commaIdx of commas.slice(0, lastSeparateIdx + 1)) {
            const { end } = tokens[commaIdx]
            if (commaIdx + 1 < contentsEndIdx) {
                edits.replace(end, tokens[commaIdx + 1].begin, line.newInnerLine(indent))
            } else if (cursor >= end && (closeIdx === -1 || cursor <= tokens[closeIdx].begin)) {
                edits.replace(end, cursor, line.newInnerLine(indent), true) // next item is still empty
            }
        }
        if (closeIdx !== -1) {
            const closeBegin = tokens[closeIdx].begin
            const isInside = cursor <= closeBegin
            const contentEnd = tokens[closeIdx - 1].end
            const needsComma =
                !isInside &&
                itemStartIdx < contentsEndIdx &&
                line.allowsTrailingComma(openIdx, itemStartIdx)
            edits.replace(
                isInside ? Math.max(contentEnd, cursor) : contentEnd,
                closeBegin,
                (needsComma ? ',' : '') + line.newLine(indent),
            )
        }
        return true
    }

    /** Breaks the contents of an item such as `Some(foo(` while keeping its brackets together. */
    function breakOnlyItem({ dots, groups }: Postfix, itemEndIdx: number): boolean {
        const inner = groups.at(-1)
        if (dots.length > 0 || !inner) {
            return false
        }
        const innerEndIdx = inner.closeIdx === -1 ? itemEndIdx : inner.closeIdx + 1
        return innerEndIdx === itemEndIdx && addListBreaks(inner.openIdx, false)
    }

    /** Puts the body of a closure on its own line. */
    function breakClosure(paramsEndIdx: number, bodyEndIdx: number): boolean {
        const bodyIdx = paramsEndIdx + 1
        const kind = line.kindAt(bodyIdx)
        if (kind === 'THIN_ARROW' || bodyIdx >= bodyEndIdx) {
            return false
        }
        if (kind === 'OPEN_CURLY') {
            const closeIdx = closeOf(tokens, bodyIdx, bodyEndIdx)
            if (bodyIdx + 1 >= bodyEndIdx || bodyIdx + 1 === closeIdx) {
                return false
            }
            edits.replace(tokens[bodyIdx].end, tokens[bodyIdx + 1].begin, line.newInnerLine(indent))
            if (closeIdx !== -1) {
                const isInside = cursor <= tokens[closeIdx].begin
                const begin = tokens[closeIdx - 1].end
                edits.replace(
                    isInside ? Math.max(begin, cursor) : begin,
                    tokens[closeIdx].begin,
                    line.newLine(indent),
                )
            }
            return true
        }
        encloseInBlock(tokens[paramsEndIdx].end, tokens[bodyIdx].begin, tokens[bodyEndIdx - 1].end)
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
function breakPackedLine(line: RustLine): KeyEdit | undefined {
    const { tokens, firstIdx, cursor, cursorIdx } = line
    const openIdx = openBefore(tokens, firstIdx)
    if (openIdx === -1) {
        return undefined
    }
    const items = line.itemsIn(openIdx, cursorIdx)
    const isPacked =
        line.isPacked(openIdx, cursorIdx) ||
        items.length - 1 > line.lastSeparateItem(openIdx, cursorIdx)
    const [itemStartIdx] = items.at(-1)!
    if (!isPacked || itemStartIdx <= firstIdx || itemStartIdx >= cursorIdx) {
        return undefined
    }
    return Edits.newInstance(cursor)
        .replace(tokens[itemStartIdx - 1].end, tokens[itemStartIdx].begin, line.newLine())
        .finish()
}

/** Continues a string literal in the next line using `\`, which excludes the line break from it. */
function breakString(line: RustLine, tok: Token): KeyEdit | undefined {
    const { text, cursor, keyIn } = line
    const isContinued = tok.begin < line.begin
    const contentBegin = isContinued
        ? line.begin + line.indent.length
        : text.indexOf('"', tok.begin) + 1
    const contentEnd = tok.end - 1
    const maxEnd = Math.min(contentEnd, cursor, line.begin + line.limit! - '\\'.length)
    for (let pos = maxEnd; pos > contentBegin; --pos) {
        // a space after `\` would be lost
        const next = pos === cursor ? keyIn : text[pos]
        if (text[pos - 1] === ' ' && next !== ' ' && next !== '"') {
            const indent = isContinued ? line.indent : ' '.repeat(contentBegin - line.begin)
            return Edits.newInstance(cursor)
                .replace(pos, pos, '\\' + line.newLine(indent), true)
                .finish()
        }
    }
    return undefined
}
