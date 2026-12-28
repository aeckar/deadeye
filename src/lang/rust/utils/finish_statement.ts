//! Finishes the code at the cursor when `;` is typed, and moves on to what is written next.
//!
//! Used by the completion for `;`. Finds the code using `code_view.ts`, and joins separate words
//! before the cursor using `match_name.ts`.
//!
//! Each method of `StatementFinisher` handles one kind of code, and moves the cursor to one of the
//! following:
//! - The next part of a declaration, such as the parameters after the name of a function
//! - The block of a declaration or expression, which is added if missing
//! - A new line, either after the statement or after the block that it returns from
//!
//! Symbols that are added for the next part are removed again if it is left empty. This way, `;`
//! can be typed repeatedly without keeping track of the last key.
import rustScopes from '@/lang/rust/scopes'
import CodeView, { Statement } from '@/lang/rust/utils/code_view'
import { joinWords } from '@/lang/rust/utils/match_name'
import { CompletionContext, CursorEdit } from '@/schema/completions'
import { ScopeKind } from '@/schema/scopes'
import { Token, UnknownTokenKind } from '@/schema/syntax'
import EditBuilder from '@/utils/edits'

/** A set of token kinds, used to group those that are treated the same way. */
type KindSet = ReadonlySet<UnknownTokenKind>

/** Declarations that end with a block, aside from functions. */
const ITEM_KINDS: KindSet = new Set([
    'STRUCT',
    'UNION',
    'ENUM',
    'TRAIT',
    'IMPL',
    'MOD',
    'EXTERN',
    'MACRO_RULES',
])

/** Declarations that may end with a semicolon instead of a block. */
const BODILESS_KINDS: KindSet = new Set(['STRUCT', 'MOD'])

/** Keywords that a block must follow, either directly or after an expression. */
const HEADER_KINDS: KindSet = new Set(['IF', 'WHILE', 'MATCH', 'FOR', 'LOOP', 'ELSE', 'UNSAFE'])
/** The {@link HEADER_KINDS} that a block directly follows, without a condition or alike. */
const EMPTY_HEADER_KINDS: KindSet = new Set(['LOOP', 'ELSE', 'UNSAFE'])

/** Statements that do not need a semicolon if they end with a block. */
const BLOCK_KINDS: KindSet = new Set([...ITEM_KINDS, ...HEADER_KINDS, 'FN', 'OPEN_CURLY'])

/** Statements that leave their block, so `;` moves the cursor out after the last one. */
const JUMP_KINDS: KindSet = new Set(['RETURN', 'BREAK', 'CONTINUE'])

/** Statements that never have a value. */
const VOID_KINDS: KindSet = new Set([
    ...JUMP_KINDS,
    ...ITEM_KINDS,
    'FN',
    'LET',
    'CONST',
    'STATIC',
    'USE',
    'TYPE',
    'HASH',
])

/** Matches `=` and operators such as `+=`. */
const ASSIGN_KIND = /^(?:EQUALS|[A-Z]+_ASSIGN)$/

/** Tokens after a `:` that is missing a type or value. */
const AFTER_EMPTY_TYPE_KINDS: KindSet = new Set([
    'EQUALS',
    'COMMA',
    'CLOSE_PAREN',
    'CLOSE_CURLY',
    'CLOSE_CLOSURE_PARAMS',
])

/** Blocks that never have a value. */
const VOID_SCOPES: ReadonlySet<string | undefined> = new Set([
    'loop',
    'whileLoop',
    'forLoop',
    'struct',
    'enum',
    'trait',
    'impl',
    'mod',
    'externBlock',
])

/** Macros that do nothing as a statement. */
const VALUE_MACROS: ReadonlySet<string> = new Set(['vec', 'format', 'matches', 'concat'])

/**
 * What an expression is written for:
 * - `effect`: Something it does, such as an assignment. Also used for anything else without a
 *   value.
 * - `call`: Either, since the result may not be needed.
 * - `value`: Only its value, so it does nothing as a statement.
 *
 * @see {@link StatementFinisher.purposeOf}
 */
type Purpose = 'effect' | 'call' | 'value'

/**
 * Returns the edit that finishes the code at the cursor, or `undefined` if `;` should be typed
 * as usual, such as in a string or if a bracket is missing.
 *
 * Called by the completion for `;`, which applies the result instead of typing the key:
 * 1. {@link CodeView} reads the code as it was before the key
 * 2. {@link joinWords} combines separate words, which is queued in an {@link EditBuilder}
 * 3. {@link StatementFinisher} queues the remaining edits and places the cursor
 *
 * The counterpart for `,` is `finishItem` in `finish_item.ts`.
 */
export function finishStatement(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): CursorEdit | undefined {
    const code = CodeView.newInstance(ctx)
    if (code.isInText || ctx.inScope('macroRules')) {
        return undefined
    }
    const edits = EditBuilder.newInstance(ctx.docInfo.document)
    const words = code.hasWordBefore ? joinWords(ctx, code.nextIdx) : undefined
    if (words) {
        edits.replace(words.begin, words.end, words.name)
    }
    return StatementFinisher.newInstance(code, edits).finish()
}

/**
 * Returns an edit that changes nothing, to be applied instead of a space, if `;` already added one
 * directly before the cursor. This way, `[u8; 4]` can still be typed as usual.
 *
 * Called by the same completion as {@link finishStatement}, since that is what adds the space after
 * `;` in an array, `->`, `=>` and `in`.
 */
export function skipSpace(
    ctx: CompletionContext<ScopeKind<typeof rustScopes>>,
): CursorEdit | undefined {
    if (!ctx.left().rest().endsWith('  ')) {
        return undefined
    }
    const code = CodeView.newInstance(ctx)
    const { tokens, cursor, nextIdx } = code
    const prevKind = code.kindAt(nextIdx - 1) ?? 'UNKNOWN'
    const isAdded =
        prevKind === 'SEMICOLON'
            ? code.kindAt(code.openBefore(nextIdx)) === 'OPEN_BRAC'
            : ['THIN_ARROW', 'FAT_ARROW', 'IN'].includes(prevKind)
    return isAdded && tokens[nextIdx - 1].end === cursor - 1 ? { edits: [], cursor } : undefined
}

/**
 * Decides what `;` does at the cursor. Created by {@link finishStatement} for a single key press.
 *
 * The rules share the same code, edits and brackets, and call each other, such as when leaving
 * several blocks at once. A class holds these, so that they are not passed to every rule.
 *
 * Relationships:
 * - {@link CodeView} answers questions about the existing code, and never changes it
 * - {@link EditBuilder} collects the changes, so that they are applied all at once
 * - {@link Statement} is what most rules work on, as found by {@link CodeView.statementAt}
 *
 * Tokens are referred to by index, where -1 means there is none.
 *
 * @see {@link StatementFinisher.finish} for the order of the rules
 */
class StatementFinisher {
    private constructor(
        private readonly code: CodeView,
        private readonly edits: EditBuilder,

        /** The brackets around the cursor in the same statement, from nearest to farthest. */
        private readonly groups: readonly number[],

        /** The `{` that the statement is directly inside of, or -1 if at the top level. */
        private readonly blockIdx: number,
    ) {}

    /**
     * Separates the brackets around the cursor into those that are part of the statement, and the
     * block that contains it.
     *
     * @see {@link CodeView.isGroup}
     */
    static newInstance(code: CodeView, edits: EditBuilder): StatementFinisher {
        const groups: number[] = []
        let blockIdx = code.openBefore(code.nextIdx)
        while (blockIdx !== -1 && code.isGroup(blockIdx)) {
            groups.push(blockIdx)
            blockIdx = code.openBefore(blockIdx)
        }
        return new this(code, edits, groups, blockIdx)
    }

    /**
     * Applies the first rule that matches, in the following order:
     * 1. An array with a single item is given a length: {@link finishLength}
     * 2. A blank line leaves its block: {@link finishBlock}
     * 3. A field or variant ends the `struct` or `enum` around it: {@link leave}
     * 4. Before its body, a function or declaration moves on to its next part:
     *    {@link finishSignature} and {@link finishDeclaration}
     * 5. A match arm is given `=>`, or a block after it
     * 6. A closure or condition is given a block: {@link finishClosure} and {@link finishHeader}
     * 7. Anything else is ended as a statement: {@link end}
     *
     * The order matters, since the last rule would accept most of the earlier cases. A rule may
     * also queue an edit without matching, which a later one then applies. If this
     * returns `undefined`, every queued edit is discarded.
     */
    finish(): CursorEdit | undefined {
        const { code, groups, blockIdx } = this
        const { tokens } = code
        if (
            [...groups, blockIdx].some(e => e !== -1 && code.matchOf(e) === -1) ||
            groups.some(e => code.kindAt(e) === 'OPEN_CURLY' && code.scopeIn(e) === 'declMacro')
        ) {
            return undefined
        }
        if (groups.length !== 0 && this.isBlankEnd()) {
            this.removeBlankLine()
        }
        const arrayIdx = groups.find(e => code.kindAt(e) === 'OPEN_BRAC')
        const length = arrayIdx === undefined ? undefined : this.finishLength(arrayIdx)
        if (length) {
            return length
        }
        const anchorIdx = groups.at(-1) ?? this.anchorAtCursor()
        if (code.isComment(anchorIdx)) {
            return undefined
        }
        if (anchorIdx === -1) {
            return blockIdx === -1 ? undefined : this.finishBlock()
        }
        if (['struct', 'enum'].includes(code.scopeIn(blockIdx) ?? '')) {
            return this.leave(blockIdx)
        }
        const found = code.statementAt(anchorIdx)
        if (!found || tokens.slice(found.startIdx, found.lastIdx + 1).some(e => e.isUnknown)) {
            return undefined
        }
        const { startIdx, headIdx, lastIdx, kind } = found
        const bodyIdx = code.findOuter('OPEN_CURLY', headIdx, lastIdx)
        if (bodyIdx === -1 || code.cursor <= tokens[bodyIdx].begin) {
            if (kind === 'FN') {
                return this.finishSignature(found, bodyIdx)
            }
            if (ITEM_KINDS.has(kind) && !(kind === 'UNION' && code.kindAt(headIdx + 1) !== 'ID')) {
                return this.finishDeclaration(found, bodyIdx)
            }
        }
        if (code.isArms(blockIdx) && kind !== 'HASH') {
            const arrowIdx = code.findOuter('FAT_ARROW', startIdx, lastIdx)
            if (arrowIdx === -1) {
                return this.insertAfter(lastIdx, ' => ')
            }
            if (arrowIdx === lastIdx) {
                return this.addBody(startIdx, arrowIdx)
            }
        }
        const header = this.finishClosure() ?? this.finishHeader(found)
        if (header) {
            return header
        }
        let valueIdx = lastIdx
        while (['EQUALS', 'COLON'].includes(code.kindAt(valueIdx)!) && valueIdx > startIdx) {
            valueIdx -= 1 // missing value or type
        }
        this.removeEmptyTypes(startIdx, valueIdx)
        return this.end(found, valueIdx)
    }

    /**
     * Returns a token of the statement at the cursor, or -1 if there is none in this line.
     *
     * {@link CodeView.statementAt} finds the rest of the statement from it.
     */
    private anchorAtCursor(): number {
        const { code, blockIdx } = this
        const { tokens, cursor, nextIdx } = code
        let idx = nextIdx - 1
        if (idx > blockIdx && code.isSameLine(tokens[idx].begin, cursor)) {
            if (['SEMICOLON', 'COMMA'].includes(code.kindAt(idx)!) && idx - 1 > blockIdx) {
                idx -= 1
            }
            return code.isClose(idx) ? code.matchOf(idx) : idx
        }
        const next = tokens[nextIdx]
        return next && !code.isClose(nextIdx) && code.isSameLine(cursor, next.begin) ? nextIdx : -1
    }

    /**
     * Begins the length of an array with a single item, or removes it if already begun.
     *
     * A removal is only queued, so that a later rule also ends the statement.
     */
    private finishLength(openIdx: number): CursorEdit | undefined {
        const { code, edits } = this
        const { tokens } = code
        const closeIdx = code.matchOf(openIdx)
        const { begin } = tokens[closeIdx]
        if (
            openIdx + 1 === closeIdx ||
            code.isOperandEnd(openIdx - 1) || // index
            code.isAttribute(openIdx) ||
            !code.isSameLine(tokens[openIdx].begin, begin) ||
            code.findOuter('COMMA', openIdx + 1, closeIdx - 1) !== -1
        ) {
            return undefined
        }
        const semicolonIdx = code.findOuter('SEMICOLON', openIdx + 1, closeIdx - 1)
        if (semicolonIdx === -1) {
            return edits.finish(tokens[closeIdx - 1].end, begin, '; ')
        }
        if (semicolonIdx === closeIdx - 1) {
            edits.replace(tokens[semicolonIdx - 1].end, begin, '')
        }
        return undefined
    }

    /**
     * Moves from the name of a function to its parameters, then its return type, then its body.
     *
     * The next part is chosen by where the cursor is, so nothing is remembered between key presses.
     * Type parameters are skipped using {@link paramsAfter}. A complete signature is followed by a
     * body using {@link addBody} or {@link enter}, or is ended by
     * {@link end} if a body can be left out.
     */
    private finishSignature(found: Statement, bodyIdx: number): CursorEdit | undefined {
        const { code, edits } = this
        const { tokens, cursor } = code
        const { headIdx, lastIdx, blockIdx } = found
        if (code.kindAt(headIdx + 1) !== 'ID') {
            return undefined // missing name
        }
        const paramsIdx = this.paramsAfter(headIdx + 1, lastIdx)
        if (paramsIdx > lastIdx) {
            return this.insertAfter(lastIdx, '(', ')')
        }
        if (code.kindAt(paramsIdx) !== 'OPEN_PAREN') {
            return undefined // missing bracket
        }
        const closeIdx = code.matchOf(paramsIdx)
        const { begin, end } = tokens[closeIdx]
        if (cursor <= tokens[paramsIdx].begin) {
            return edits.finish(begin, begin, '')
        }
        const whereIdx = code.findOuter('WHERE', headIdx, lastIdx)
        const afterTypeIdx = whereIdx !== -1 ? whereIdx : bodyIdx !== -1 ? bodyIdx : lastIdx + 1
        const afterType = afterTypeIdx > lastIdx ? '' : ' '
        const hasArrow = code.kindAt(closeIdx + 1) === 'THIN_ARROW'
        const isEmpty = hasArrow && afterTypeIdx === closeIdx + 2
        if (cursor <= begin) {
            this.removeEmptyTypes(paramsIdx, closeIdx)
            if (hasArrow) {
                const typeEnd = tokens[afterTypeIdx - 1].end
                return isEmpty
                    ? this.insertAfter(closeIdx + 1, ' ', afterType)
                    : edits.finish(typeEnd, typeEnd, '')
            }
        }
        if (!hasArrow && (whereIdx === -1 || cursor <= tokens[whereIdx].begin)) {
            return this.insertAfter(closeIdx, ' -> ', afterType)
        }
        const ownerKind = code.statementAt(blockIdx)?.kind
        const canOmitBody = ownerKind === 'TRAIT' || ownerKind === 'EXTERN'
        if (bodyIdx === -1) {
            const endIdx = isEmpty && whereIdx === -1 ? closeIdx : lastIdx
            return canOmitBody ? this.end(found, endIdx) : this.addBody(headIdx, endIdx, lastIdx)
        }
        if (isEmpty) {
            edits.replace(end, this.skipSpaces(tokens[closeIdx + 1].end), ' ')
        }
        return this.enter(headIdx, bodyIdx)
    }

    /** Returns the token after the name of a function and its type parameters, if any. */
    private paramsAfter(nameIdx: number, lastIdx: number): number {
        const { code } = this
        let idx = nameIdx + 1
        while (idx <= lastIdx && code.isWord(idx)) {
            idx += 1 // separate words
        }
        let depth = 0
        while (idx <= lastIdx) {
            const change = code.angleDepth(idx)
            if (change === 0 && depth === 0) {
                break
            }
            depth += change
            idx += 1
        }
        return depth === 0 ? idx : nameIdx
    }

    /**
     * Ends the declaration if it is valid without a block, and otherwise moves into the block.
     *
     * @see {@link BODILESS_KINDS}
     */
    private finishDeclaration(found: Statement, bodyIdx: number): CursorEdit | undefined {
        const { headIdx, lastIdx, kind } = found
        if (headIdx === lastIdx) {
            return undefined // missing name
        }
        if (bodyIdx !== -1) {
            return this.enter(headIdx, bodyIdx)
        }
        const isCrate = kind === 'EXTERN' && this.code.kindAt(headIdx + 1) === 'CRATE'
        return BODILESS_KINDS.has(kind) || isCrate
            ? this.end(found)
            : this.addBody(headIdx, lastIdx)
    }

    /** Adds a block after the parameters of a closure that the cursor is in, or directly after. */
    private finishClosure(): CursorEdit | undefined {
        const { code, groups } = this
        const [openIdx] = groups
        const isInside = code.kindAt(openIdx) === 'OPEN_CLOSURE_PARAMS'
        const closeIdx = isInside ? code.matchOf(openIdx) : code.nextIdx - 1
        const nextKind = code.kindAt(closeIdx + 1) ?? 'SEMICOLON'
        return code.kindAt(closeIdx) === 'CLOSE_CLOSURE_PARAMS' &&
            (code.isClose(closeIdx + 1) || ['COMMA', 'SEMICOLON'].includes(nextKind))
            ? this.addBody(closeIdx, closeIdx)
            : undefined
    }

    /**
     * Moves into the block after the condition or similar that the cursor is in, if any.
     *
     * Each bracket around the cursor is searched by {@link headerBefore}, from nearest to farthest.
     * The block is then found or added by {@link enterAfter}.
     */
    private finishHeader({ startIdx, lastIdx }: Statement): CursorEdit | undefined {
        const { code, groups } = this
        let beforeIdx = code.nextIdx
        for (const openIdx of [...groups, startIdx - 1]) {
            const headerIdx = this.headerBefore(beforeIdx, openIdx)
            if (headerIdx !== -1) {
                const endIdx = openIdx < startIdx ? lastIdx : code.matchOf(openIdx) - 1
                return this.enterAfter(headerIdx, beforeIdx, endIdx)
            }
            beforeIdx = openIdx
        }
        return undefined
    }

    /** Returns the keyword of an unfinished header in the given bracket, or -1 if there is none. */
    private headerBefore(beforeIdx: number, openIdx: number): number {
        const { code, groups, blockIdx } = this
        const isArm = code.isArms(blockIdx) && !groups.includes(openIdx)
        for (let idx = beforeIdx - 1; idx > openIdx; --idx) {
            const kind = code.kindAt(idx)!
            if (['CLOSE_CURLY', 'SEMICOLON', 'COMMA', 'FAT_ARROW'].includes(kind)) {
                return -1
            }
            if (code.isClose(idx)) {
                idx = code.matchOf(idx)
                if (idx === -1) {
                    return -1
                }
            } else if (HEADER_KINDS.has(kind) && !isOther(idx)) {
                const isEmpty = idx === code.nextIdx - 1
                return isEmpty === EMPTY_HEADER_KINDS.has(kind) ? idx : -1
            }
        }
        return -1

        /** Returns true if this begins a match guard, or lifetimes such as `for<'a>`. */
        function isOther(idx: number): boolean {
            if (code.kindAt(idx) !== 'IF') {
                return code.kindAt(idx + 1) === 'OPEN_ANGLE'
            }
            return (
                (isArm && code.findOuter('FAT_ARROW', openIdx + 1, idx) === -1) ||
                (idx - 1 > openIdx && code.isOperandEnd(idx - 1))
            )
        }
    }

    /** Moves into the block of a header, which is added if there is none before the last token. */
    private enterAfter(headerIdx: number, beforeIdx: number, lastIdx: number): CursorEdit {
        const { code } = this
        let endIdx = beforeIdx - 1
        for (let idx = beforeIdx; idx <= lastIdx; ++idx) {
            const kind = code.kindAt(idx)!
            if (kind === 'OPEN_CURLY') {
                return this.enter(headerIdx, idx)
            }
            if (['COMMA', 'SEMICOLON', 'ELSE'].includes(kind)) {
                break
            }
            idx = code.isOpen(idx) ? code.matchOf(idx) : idx
            endIdx = idx
        }
        return code.kindAt(headerIdx) === 'FOR' && code.findOuter('IN', headerIdx, endIdx) === -1
            ? this.insertAfter(endIdx, ' in ')
            : this.addBody(headerIdx, endIdx)
    }

    /**
     * Removes any `:` that is missing a type or value after it.
     *
     * Needed since another completion may add one, expecting a type that is then left out.
     */
    private removeEmptyTypes(startIdx: number, lastIdx: number) {
        const { code, edits } = this
        const { tokens } = code
        for (let idx = startIdx + 1; idx < lastIdx; ++idx) {
            const nextKind = code.kindAt(idx + 1)!
            if (code.kindAt(idx) !== 'COLON' || !AFTER_EMPTY_TYPE_KINDS.has(nextKind)) {
                continue
            }
            const { end } = tokens[idx - 1]
            const { begin } = tokens[idx + 1]
            if (code.isSameLine(end, begin)) {
                const hasSpace = nextKind === 'EQUALS' || nextKind === 'CLOSE_CURLY'
                edits.replace(end, begin, hasSpace ? ' ' : '')
            } else {
                edits.replace(end, tokens[idx].end, '')
            }
        }
    }

    /**
     * Ends the statement and begins the next line, or leaves the block if this returns from it.
     *
     * Every rule that finishes a statement ends here. {@link purposeOf} and {@link hasValue} decide
     * whether to {@link leave} the block or to {@link beginLine} inside of it.
     *
     * @param valueIdx The token to end the statement after, which removes any that follow.
     */
    private end(found: Statement, valueIdx: number = found.lastIdx): CursorEdit | undefined {
        const { code, edits } = this
        const { tokens } = code
        const { blockIdx, startIdx, lastIdx, terminatorIdx, kind } = found
        const { end } = tokens[valueIdx]
        const hasEnd = terminatorIdx !== -1
        const isArm = code.isArms(blockIdx)
        if (!isArm && this.isLast(found)) {
            if (JUMP_KINDS.has(kind)) {
                edits.replace(end, end, hasEnd ? '' : ';')
                return this.leave(blockIdx)
            }
            if (!hasEnd && this.purposeOf(found) === 'value' && this.hasValue(blockIdx)) {
                return this.leave(blockIdx)
            }
        }
        let indent = code.indentAt(tokens[startIdx].begin)
        const block = tokens[blockIdx]
        if (block && code.isSameLine(block.begin, tokens[code.matchOf(blockIdx)].begin)) {
            indent = code.innerIndent(code.indentAt(block.begin))
            edits.replace(block.end, tokens[blockIdx + 1].begin, '\n' + indent)
        }
        const isItem = kind === 'FN' || ITEM_KINDS.has(kind)
        const hasBody = code.kindAt(lastIdx) === 'CLOSE_CURLY'
        if (hasEnd) {
            if (valueIdx !== lastIdx) {
                edits.replace(end, tokens[terminatorIdx].begin, '')
            }
            return this.beginLine(tokens[terminatorIdx].end, indent)
        }
        const separator = this.isBlock(found) ? '' : isArm ? ',' : ';'
        edits.replace(end, tokens[lastIdx].end, separator)
        return this.beginLine(tokens[lastIdx].end, indent, isItem && hasBody)
    }

    /** Leaves the block at the cursor from a blank line. */
    private finishBlock(): CursorEdit | undefined {
        const { code, edits, blockIdx } = this
        const { tokens, nextIdx } = code
        const lastIdx = nextIdx - 1
        if (this.isBlankEnd() || (lastIdx === blockIdx && code.isClose(nextIdx))) {
            if (code.kindAt(lastIdx) === 'SEMICOLON' && this.hasValue(blockIdx)) {
                const last = code.statementAt(lastIdx - 1)
                if (last && this.purposeOf(last) !== 'effect') {
                    edits.replace(tokens[lastIdx].begin, tokens[lastIdx].end, '') // return the value
                }
            }
            this.removeBlankLine()
        }
        return this.leave(blockIdx)
    }

    /** Returns true if the cursor is in a blank line, directly before a closing bracket. */
    private isBlankEnd(): boolean {
        const { code } = this
        const { tokens, cursor, nextIdx } = code
        return (
            code.isClose(nextIdx) &&
            !code.isSameLine(tokens[nextIdx - 1].end, cursor) &&
            !code.isSameLine(cursor, tokens[nextIdx].begin)
        )
    }

    /** Removes the line of the cursor before a closing bracket, and any other blank ones. */
    private removeBlankLine() {
        const { code, edits } = this
        const { text, tokens, nextIdx } = code
        const { end } = tokens[nextIdx - 1]
        const { begin } = tokens[nextIdx]
        const lineBegin = text.lastIndexOf('\n', begin - 1) + 1
        const closing = lineBegin <= end ? ' ' : '\n' + text.slice(lineBegin, begin)
        edits.replace(end, begin, code.isOpen(nextIdx - 1) ? '' : closing)
    }

    /**
     * Ends the statement that contains the block.
     *
     * Since {@link end} may call this again, the cursor moves outward until a statement does not
     * return from its block.
     */
    private leave(blockIdx: number): CursorEdit | undefined {
        const found = this.code.statementAt(blockIdx)
        return found && this.end(found)
    }

    /** Returns true if nothing follows the statement in its block, aside from comments. */
    private isLast({ blockIdx, lastIdx, terminatorIdx }: Statement): boolean {
        let idx = Math.max(lastIdx, terminatorIdx) + 1
        while (this.code.isComment(idx)) {
            idx += 1
        }
        return blockIdx !== -1 && idx === this.code.matchOf(blockIdx)
    }

    /**
     * Returns true if the statement ends with a block, or otherwise needs no semicolon.
     *
     * @see {@link BLOCK_KINDS}
     */
    private isBlock({ blockIdx, lastIdx, headIdx, kind }: Statement): boolean {
        const { code } = this
        if (kind === 'HASH') {
            return code.isClose(lastIdx) && code.isAttribute(code.matchOf(lastIdx))
        }
        if (code.kindAt(lastIdx) !== 'CLOSE_CURLY') {
            return false
        }
        const prevIdx = code.matchOf(lastIdx) - 1
        return code.isArms(blockIdx)
            ? code.kindAt(prevIdx) === 'FAT_ARROW'
            : BLOCK_KINDS.has(kind) || (code.kindAt(prevIdx) === 'BANG' && prevIdx === headIdx + 1)
    }

    /**
     * Returns what the statement is written for, which is used to tell if it returns from its
     * block.
     *
     * Since types are unknown, this is a guess based on its tokens.
     *
     * @see {@link hasValue} for whether the block has a value to return
     */
    private purposeOf(found: Statement): Purpose {
        const { code } = this
        const { startIdx, lastIdx, kind } = found
        if (VOID_KINDS.has(kind) || this.isBlock(found)) {
            return 'effect'
        }
        const outerIdxs = [...code.outerIdxs(startIdx, lastIdx)]
        if (outerIdxs.some(e => ASSIGN_KIND.test(code.kindAt(e)!))) {
            return 'effect'
        }
        if (kind === 'BANG' || outerIdxs.some(e => code.isOperator(e))) {
            return 'value'
        }
        const lastKind = code.kindAt(lastIdx)!
        if (lastKind === 'QMARK' || lastKind === 'AWAIT') {
            return 'call'
        }
        const calleeIdx = code.isClose(lastIdx) ? code.matchOf(lastIdx) - 1 : -1
        if (code.kindAt(calleeIdx) === 'BANG') {
            return VALUE_MACROS.has(code.textAt(calleeIdx - 1)) ? 'value' : 'effect'
        }
        if (lastKind !== 'CLOSE_PAREN' || calleeIdx < startIdx) {
            return 'value'
        }
        // types are only called to construct them, as in `Some(a)`
        return /^\p{Lu}/u.test(code.textAt(calleeIdx)) ? 'value' : 'call'
    }

    /**
     * Returns true if the value of the block is used, or if that cannot be told.
     *
     * A statement is only returned from the block if this and {@link purposeOf} both allow it.
     */
    private hasValue(openIdx: number): boolean {
        const { code } = this
        const scope = code.scopeIn(openIdx)
        if (VOID_SCOPES.has(scope)) {
            return false
        }
        const found = code.statementAt(openIdx)
        if (!found || scope === 'closure') {
            return found !== undefined
        }
        if (scope === 'fn') {
            return code.findOuter('THIN_ARROW', found.headIdx, openIdx) !== -1
        }
        if (code.isArms(found.blockIdx)) {
            return this.hasValue(found.blockIdx)
        }
        const closeIdx = code.matchOf(openIdx)
        const isStatement =
            found.anchorIdx === openIdx &&
            BLOCK_KINDS.has(found.kind) &&
            (closeIdx === found.lastIdx || code.kindAt(closeIdx + 1) === 'ELSE')
        return !isStatement || (this.isLast(found) && this.hasValue(found.blockIdx))
    }

    /** Inserts text after a token, and places the cursor between the two strings. */
    private insertAfter(idx: number, before: string, after?: string): CursorEdit {
        const { end } = this.code.tokens[idx]
        return this.edits.finish(end, this.skipSpaces(end), before, after)
    }

    /**
     * Adds a block after a token, and moves into it.
     *
     * Unlike {@link enter}, this is used if the block does not exist yet.
     *
     * @param lastIdx The last token to be replaced, if there are any before the block.
     */
    private addBody(headerIdx: number, idx: number, lastIdx: number = idx): CursorEdit {
        const { code, edits } = this
        const { tokens } = code
        const outer = code.indentAt(tokens[headerIdx].begin)
        const end = this.skipSpaces(tokens[lastIdx].end)
        return edits.finish(tokens[idx].end, end, ` {\n${code.innerIndent(outer)}`, `\n${outer}}`)
    }

    /**
     * Moves to a new line at the beginning of an existing block.
     *
     * @see {@link addBody}
     */
    private enter(headerIdx: number, openIdx: number): CursorEdit {
        const { code } = this
        const { tokens } = code
        const outer = code.indentAt(tokens[headerIdx].begin)
        return this.beginLine(tokens[openIdx].end, code.innerIndent(outer))
    }

    /**
     * Moves to a new line after the offset, or to the next one if it is blank.
     *
     * Used by both {@link end} and {@link enter}, so that blank lines are treated the same way.
     *
     * @param isSpaced If true, there is also a blank line before the cursor, and after it if
     * needed.
     */
    private beginLine(offset: number, indent: string, isSpaced: boolean = false): CursorEdit {
        const { code, edits } = this
        const { text, tokens } = code
        let nextIdx = Token.indexFrom(tokens, offset)
        let begin = offset
        if (code.isComment(nextIdx) && code.isSameLine(offset, tokens[nextIdx].begin)) {
            begin = tokens[nextIdx].end
            nextIdx += 1
        }
        const next = tokens[nextIdx]
        const end = next?.begin ?? text.length
        const space = text.slice(begin, end)
        const lineBreaks = space.split('\n').length - 1
        const isClose = code.isClose(nextIdx)
        const above = isSpaced ? 2 : 1
        const minBelow = !next ? Math.min(lineBreaks, 1) : isSpaced && !isClose ? 2 : 1
        const below = '\n'.repeat(Math.max(lineBreaks - above, minBelow))
        return edits.finish(begin, end, '\n'.repeat(above) + indent, below + nextIndent())

        function nextIndent(): string {
            if (!next) {
                return ''
            }
            if (lineBreaks !== 0) {
                return space.slice(space.lastIndexOf('\n') + 1)
            }
            return isClose ? code.indentAt(tokens[code.matchOf(nextIdx)].begin) : indent
        }
    }

    /** Returns the offset after any spaces in the same line. */
    private skipSpaces(offset: number): number {
        const { text } = this.code
        let end = offset
        while (text[end] === ' ' || text[end] === '\t') {
            end += 1
        }
        return end
    }
}
