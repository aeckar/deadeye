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
const BLOCK_BEGIN: ReadonlySet<UnknownTokenKind> = new Set([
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

/** Statements that may end with a block. */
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
    readonly blockIdx: number
    readonly startIdx: number

    /** The index of the last token, excluding the semicolon. */
    readonly lastIdx: number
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
            .replace(begin, cursor, item.name + ';' + ctx.eol + line.newLine(), true)
            .finish({ skipsKey: true, skipsNext: NEW_LINE_KEYS, isRevertible: true })
    }

    // Find every bracket around the cursor in the same statement
    const groups: number[] = []
    let blockIdx = openBefore(tokens, cursorIdx)
    while (blockIdx !== -1 && !isStatementBlock(blockIdx)) {
        const closeIdx = closeOf(tokens, blockIdx)
        if (
            closeIdx === -1 ||
            (line.macroName(blockIdx) !== undefined && line.kindAt(blockIdx) === 'OPEN_CURLY')
        ) {
            return undefined
        }
        groups.push(blockIdx)
        blockIdx = openBefore(tokens, blockIdx)
    }
    const arrayIdx = groups.find(e => line.kindAt(e) === 'OPEN_BRAC')
    if (arrayIdx !== undefined && needsLength(arrayIdx)) {
        if (!ctx.isRepeated) {
            const closeIdx = closeOf(tokens, arrayIdx)
            const { end } = tokens[closeIdx - 1]
            return edits.replace(end, tokens[closeIdx].begin, '; ').finish({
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
    const anchorIdx = groups.at(-1) ?? anchorAtCursor()
    const found = anchorIdx === undefined ? undefined : statementAt(anchorIdx, blockIdx)
    if (
        !found ||
        tokens
            .slice(found.startIdx, found.lastIdx + 1)
            .some(e => e.isUnknown || MACRO_KINDS.has(e.kind))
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
    for (const openIdx of groups) {
        tidyList(openIdx)
    }
    return endStatement(found)

    /** Returns the index of a token at the cursor that is not inside of any brackets. */
    function anchorAtCursor(): number | undefined {
        const prevIdx = cursorIdx - 1
        const hasPrev = prevIdx > blockIdx && tokens[prevIdx].begin >= line.begin
        if (hasPrev && line.kindAt(prevIdx) !== 'SEMICOLON') {
            return isClose(tokens[prevIdx]) ? openBefore(tokens, prevIdx) : prevIdx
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
    function needsLength(openIdx: number): boolean {
        const closeIdx = closeOf(tokens, openIdx)
        const isIndex = OPERAND_KINDS.has(line.kindAt(openIdx - 1) ?? 'UNKNOWN')
        return (
            !isIndex &&
            line.kindAt(openIdx - 1) !== 'HASH' &&
            openIdx + 1 < closeIdx &&
            !isUnfinished(closeIdx - 1) &&
            !topLevel(tokens, openIdx + 1, closeIdx).some(e =>
                ['COMMA', 'SEMICOLON'].includes(line.kindAt(e)!),
            )
        )
    }

    /** Returns true if the given `{` opens a block that contains statements or items. */
    function isStatementBlock(openIdx: number): boolean {
        return (
            line.kindAt(openIdx) === 'OPEN_CURLY' &&
            !['PATH_SEP', 'USE'].includes(line.kindAt(openIdx - 1) ?? '') &&
            line.macroName(openIdx) === undefined &&
            !LIST_SCOPES.includes(line.blockScope(openIdx) ?? '')
        )
    }

    /** Returns the statement in the given block that contains a token directly inside of it. */
    function statementAt(anchorIdx: number, blockIdx: number): Statement | undefined {
        let startIdx = anchorIdx
        while (startIdx > blockIdx + 1 && !isBoundary(startIdx)) {
            startIdx = isClose(tokens[startIdx - 1])
                ? openBefore(tokens, startIdx - 1)
                : startIdx - 1
            if (startIdx === -1) {
                return undefined
            }
        }
        while (isComment(startIdx)) {
            startIdx += 1
        }
        let lastIdx = anchorIdx
        let nextIdx = anchorIdx
        while (true) {
            if (isOpen(tokens[nextIdx])) {
                nextIdx = closeOf(tokens, nextIdx)
                if (nextIdx === -1) {
                    return undefined
                }
            }
            lastIdx = nextIdx
            nextIdx += 1
            while (isComment(nextIdx)) {
                nextIdx += 1
            }
            const isEnd = nextIdx >= tokens.length || isClose(tokens[nextIdx])
            if (isEnd || line.kindAt(nextIdx) === 'SEMICOLON' || isBoundary(nextIdx)) {
                break
            }
        }
        const hasSemicolon = line.kindAt(nextIdx) === 'SEMICOLON'
        let firstIdx = startIdx
        while (firstIdx < lastIdx && PREFIX_KINDS.has(line.kindAt(firstIdx)!)) {
            firstIdx += 1
            if (line.kindAt(firstIdx) === 'OPEN_PAREN') {
                firstIdx = closeOf(tokens, firstIdx) + 1 // `pub(crate)`
            }
        }
        const kind = line.kindAt(firstIdx)!
        const isBlock =
            line.kindAt(lastIdx) === 'CLOSE_CURLY' && (BLOCK_KINDS.has(kind) || isMacro())
        return { blockIdx, startIdx, lastIdx, hasSemicolon, kind, isBlock }

        function isMacro(): boolean {
            return (
                line.macroName(openBefore(tokens, lastIdx)) !== undefined && firstIdx === startIdx
            )
        }
    }

    /** Returns true if a statement begins at this token. */
    function isBoundary(idx: number): boolean {
        let prevIdx = idx - 1
        while (isComment(prevIdx)) {
            prevIdx -= 1
        }
        const prevKind = line.kindAt(prevIdx)
        if (prevKind === undefined || prevKind === 'SEMICOLON') {
            return true
        }
        const kind = line.kindAt(idx)!
        const { end, begin } = tokens[idx]
        if (!text.slice(tokens[prevIdx].end, begin).includes('\n')) {
            return false
        }
        if (isUnfinished(prevIdx)) {
            return false
        }
        if (AMBIGUOUS_KINDS.has(kind)) {
            return !/\s/.test(text[end])
        }
        if (kind === 'OPEN_CURLY') {
            return !BLOCK_BEGIN.has(line.kindAt(line.firstInLine(prevIdx))!)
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
    function isIncomplete({ startIdx, lastIdx, kind }: Statement): boolean {
        return (
            isUnfinished(lastIdx) ||
            HEADER_KINDS.has(kind) ||
            kind === 'HASH' ||
            topLevel(tokens, startIdx, lastIdx + 1).some(
                e => isUnclosedAngle(e) || (EXPR_HEADER_KINDS.has(line.kindAt(e)!) && !hasBlock(e)),
            )
        )

        function hasBlock(headerIdx: number): boolean {
            return topLevel(tokens, headerIdx, lastIdx + 1).some(
                e => line.kindAt(e) === 'OPEN_CURLY',
            )
        }

        function isUnclosedAngle(idx: number): boolean {
            const endIdx = anglesEnd(tokens, idx, lastIdx + 1)
            return isOpenAngle(tokens, idx) && angleDepth(tokens[endIdx - 1]) >= 0
        }
    }

    /** Returns true if the last item in the list is not missing a value. */
    function isListFinished(openIdx: number): boolean {
        const lastIdx = closeOf(tokens, openIdx) - 1
        return lastIdx === openIdx || line.kindAt(lastIdx) === 'COMMA' || !isUnfinished(lastIdx)
    }

    /** Removes the blank line at the cursor, and adds a missing trailing comma. */
    function tidyList(openIdx: number) {
        const closeIdx = closeOf(tokens, openIdx)
        const isInside = openIdx === groups[0]
        if (openIdx + 1 === closeIdx) {
            edits.replace(tokens[openIdx].end, tokens[closeIdx].begin, '')
            return
        }
        if (isInside && isBlank) {
            edits.replace(line.begin - ctx.eol.length, line.end, '')
        }
        if (!line.endsLine(openIdx) || !line.endsLine(closeIdx - 1)) {
            return
        }
        const lastIdx = closeIdx - 1
        const commas = topLevel(tokens, openIdx + 1, closeIdx).filter(
            e => line.kindAt(e) === 'COMMA',
        )
        const itemStartIdx = (commas.at(-1) ?? openIdx) + 1
        const isArmBlock =
            line.blockScope(openIdx) === 'match' && line.kindAt(lastIdx) === 'CLOSE_CURLY'
        if (itemStartIdx < closeIdx && !isArmBlock && !isComment(lastIdx)) {
            if (line.allowsTrailingComma(openIdx, itemStartIdx)) {
                const { end } = tokens[lastIdx]
                edits.replace(end, end, ',')
            }
        }
    }

    function endStatement(found: Statement): KeyEdit {
        const { blockIdx, lastIdx, hasSemicolon, kind } = found
        const semicolonIdx = hasSemicolon ? nextSolid(lastIdx + 1) : lastIdx
        const closeIdx = nextSolid(semicolonIdx + 1)
        const isLast = blockIdx !== -1 && closeOf(tokens, blockIdx) === closeIdx
        const isJump = JUMP_KINDS.has(kind)
        if (isLast && (isJump || (!hasSemicolon && isValue(found) && hasValue(blockIdx)))) {
            const outerIdx = blockEnd(blockIdx)
            if (outerIdx !== undefined) {
                if (isJump && !hasSemicolon) {
                    insertAfter(lastIdx, ';')
                }
                return leaveBlock(blockIdx, outerIdx)
            }
        }
        if (!hasSemicolon && !found.isBlock) {
            insertAfter(lastIdx, ';')
        }
        const isSingleLine = isLast && !lineBreakBetween(blockIdx, closeIdx)
        const isItem =
            found.isBlock && ITEM_KINDS.has(kind) && lineBreakBetween(found.startIdx, lastIdx)
        if (!isSingleLine) {
            return beginLine(semicolonIdx, line.indentAt(tokens[found.startIdx].begin), isItem)
        }
        const indent = line.indentAt(tokens[blockIdx].begin)
        edits.replace(tokens[blockIdx].end, tokens[blockIdx + 1].begin, line.newInnerLine(indent))
        const { end } = tokens[semicolonIdx]
        const inner = line.newInnerLine(indent)
        const pos = edits.moved(end) + inner.length
        edits.replace(end, tokens[closeIdx].begin, inner + line.newLine(indent))
        return finishAt(pos)
    }

    /** Returns true if this is an expression that does nothing as a statement. */
    function isValue({ startIdx, lastIdx, kind, isBlock }: Statement): boolean {
        const outer = topLevel(tokens, startIdx, lastIdx + 1)
        const lastKind = line.kindAt(lastIdx)!
        if (
            isBlock ||
            VOID_KINDS.has(kind) ||
            outer.some(e => ASSIGN_KIND.test(line.kindAt(e)!)) ||
            ['QMARK', 'AWAIT'].includes(lastKind)
        ) {
            return false
        }
        const expr = parsePostfix(tokens, startIdx, lastIdx + 1, e => line.isStructLiteral(e))
        const group = expr?.groups.at(-1)
        if (
            !expr ||
            !group ||
            group.closeIdx !== lastIdx ||
            line.kindAt(lastIdx) !== 'CLOSE_PAREN'
        ) {
            const macro = group && line.macroName(group.openIdx)
            return macro === undefined || PURE_MACROS.includes(macro)
        }
        const macro = line.macroName(group.openIdx)
        if (macro !== undefined) {
            return PURE_MACROS.includes(macro)
        }
        // constructors such as `Some(..)` are the only calls without an effect
        return !line.isCall(group.openIdx) || /^\p{Lu}/u.test(line.textOf(group.openIdx - 1))
    }

    /** Returns true if the value of the block that begins at this token is used. */
    function hasValue(openIdx: number): boolean {
        const scope = line.blockScope(openIdx) ?? ''
        if (VOID_SCOPES.includes(scope)) {
            return false
        }
        const parent = parentOf(openIdx)
        const found = statementAt(parent.anchorIdx, parent.blockIdx)
        if (!found) {
            return true
        }
        if (parent.anchorIdx === openIdx && found.kind === 'FN') {
            const kinds = topLevel(tokens, found.startIdx, openIdx).map(e => line.kindAt(e))
            const whereIdx = kinds.indexOf('WHERE')
            return kinds.slice(0, whereIdx === -1 ? undefined : whereIdx).includes('THIN_ARROW')
        }
        const isArm = line.kindAt(openIdx - 1) === 'FAT_ARROW'
        if (!found.isBlock || (parent.anchorIdx !== openIdx && !isArm)) {
            return true
        }
        const closeIdx = nextSolid(found.lastIdx + 1)
        const isLast = parent.blockIdx !== -1 && closeOf(tokens, parent.blockIdx) === closeIdx
        return isLast && hasValue(parent.blockIdx)
    }

    /** Finds the block around this one, and the token directly inside of it that leads here. */
    function parentOf(openIdx: number): { blockIdx: number; anchorIdx: number } {
        let anchorIdx = openIdx
        let blockIdx = openBefore(tokens, openIdx)
        while (blockIdx !== -1 && !isStatementBlock(blockIdx)) {
            anchorIdx = blockIdx
            blockIdx = openBefore(tokens, blockIdx)
        }
        return { blockIdx, anchorIdx }
    }

    /** Returns the last token of what the block is part of, which `;` is added to if needed. */
    function blockEnd(openIdx: number): number | undefined {
        if (line.kindAt(openIdx - 1) === 'FAT_ARROW') {
            const closeIdx = closeOf(tokens, openIdx)
            return line.kindAt(closeIdx + 1) === 'COMMA' ? closeIdx + 1 : closeIdx
        }
        const parent = parentOf(openIdx)
        const found = statementAt(parent.anchorIdx, parent.blockIdx)
        if (!found) {
            return undefined
        }
        if (found.hasSemicolon) {
            return nextSolid(found.lastIdx + 1)
        }
        if (!found.isBlock) {
            insertAfter(found.lastIdx, ';')
        }
        return found.lastIdx
    }

    function leaveBlock(openIdx: number, lastIdx: number): KeyEdit {
        const isArm = line.kindAt(openIdx - 1) === 'FAT_ARROW'
        const isMultiLine = lineBreakBetween(openIdx, closeOf(tokens, openIdx))
        const parent = parentOf(openIdx)
        const startIdx = isArm
            ? openIdx
            : (statementAt(parent.anchorIdx, parent.blockIdx)?.startIdx ?? openIdx)
        return beginLine(lastIdx, line.indentAt(tokens[startIdx].begin), isMultiLine && !isArm)
    }

    /** Begins a line after the given token, and optionally another before it. */
    function beginLine(lastIdx: number, indent: string, isSeparate: boolean): KeyEdit {
        let end = tokens[lastIdx].end
        let nextIdx = lastIdx + 1
        while (isComment(nextIdx) && !text.slice(end, tokens[nextIdx].begin).includes('\n')) {
            end = tokens[nextIdx].end
            nextIdx += 1
        }
        const gapEnd = tokens[nextIdx]?.begin ?? text.length
        const gap = text.slice(end, gapEnd)
        const count = gap.split('\n').length - 1
        const before = (isSeparate ? ctx.eol : '') + line.newLine(indent)
        const isEnd = nextIdx >= tokens.length || isClose(tokens[nextIdx])
        const gapIndent = count > 0 ? gap.slice(gap.lastIndexOf('\n') + 1) : indent
        let after = line.newLine(gapIndent)
        if (nextIdx >= tokens.length) {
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

    function lineBreakBetween(startIdx: number, endIdx: number): boolean {
        return text.slice(tokens[startIdx].begin, tokens[endIdx].end).includes('\n')
    }
}
