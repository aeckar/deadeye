import DocumentInfo from '@/document_info'
import { Token } from '@/schema/syntax'
import DocumentInfoService from '@/services/document_info_service'
import Tape from '@/tape'
import { Direction } from '@/utils/strings'
import { enqueueTask } from '@/utils/task_queue'
import { DocumentContext } from '@/utils/vscode'
import { commands, ExtensionContext, TextDocument, TextEditor, window } from 'vscode'

/** @see {@link TextDeletionService.applyCaretDelete} */
class CaretDelete {
    private readonly version: number

    private constructor(
        private readonly document: TextDocument,
        private readonly cursor: number,
        private readonly direction: Direction,
    ) {
        this.version = document.version
    }

    /** Must be called directly after the deletion, when the cursor has already moved. */
    static newInstance(document: TextDocument, cursor: number, direction: Direction): CaretDelete {
        return new this(document, cursor, direction)
    }

    /** Returns true if deleting another character would continue this deletion. */
    isContinuedBy(document: TextDocument, cursor: number, direction: Direction): boolean {
        return (
            this.document === document &&
            this.version === document.version && // no other edits
            this.cursor === cursor &&
            this.direction === direction
        )
    }
}

/**
 * # Implementation
 *
 * When performing smart deletions, it is important to strip away as much known redundant
 * data as possible. For example, if redundant whitespace is found while scanning,
 * it should be discarded even if it does not affect the position of the cursor.
 * This gives peace of mind to the client so they can place their cursor where they
 * expect it to go.
 */
class TextDeletionService {
    private static isActive = false

    /** The state after the last single-character deletion, used to undo consecutive ones at once. */
    private static lastCaretDelete: CaretDelete | null = null

    private constructor() {}

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await DocumentInfoService.start(ctx)
        ctx.subscriptions.push(
            // Smart backspace key
            //
            // Deletions share the queue of typed keys, so both are applied in order.
            commands.registerCommand('deleteLeft', () => enqueueTask(() => this.handleKey('left'))),

            // Smart delete key
            commands.registerCommand('deleteRight', () =>
                enqueueTask(() => this.handleKey('right')),
            ),
        )
    }

    private static async handleKey(direction: Direction): Promise<void> {
        const editor = window.activeTextEditor
        if (editor) {
            await this.applySmartDelete(editor, direction)
        }
    }

    static async applySmartDelete(editor: TextEditor, direction: Direction) {
        if (!editor.selection.isEmpty) {
            await this.applySmartSelectionDelete(editor)
            return
        }
        await this.applySmartCaretDelete(editor, direction)
    }

    static async applySmartSelectionDelete(editor: TextEditor) {
        const { document, selection } = editor
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            await editor.edit(editBuilder => {
                editBuilder.delete(selection)
            })
            return
        }
        const { tokens, text, context } = docInfo
        const selectionBegin = document.offsetAt(selection.start)
        const startIdx = Token.findNearest(tokens, selectionBegin, 'right')
        if (startIdx === -1) {
            await editor.edit(editBuilder => {
                editBuilder.delete(selection)
            })
            return
        }
        const selectionEnd = document.offsetAt(selection.end)
        let minBegin = selectionBegin
        let maxEnd = selectionEnd
        let foundOverlap = false
        for (let idx = startIdx; idx < tokens.length; ++idx) {
            const tok = tokens[idx]
            const overlaps = tok.begin < selectionEnd && tok.end > selectionBegin
            if (overlaps) {
                foundOverlap = true
                const isCuttable =
                    Token.isEditable(tok.kind) ||
                    tok.isBetweenQuotes(text, selectionBegin, selectionEnd)
                if (!isCuttable) {
                    if (tok.begin < minBegin) {
                        minBegin = tok.begin
                    }
                    if (tok.end > maxEnd) {
                        maxEnd = tok.end
                    }
                } else {
                    // cut through the token
                    if (tok.begin < minBegin) {
                        minBegin = selectionBegin
                    }
                    if (tok.end > maxEnd) {
                        maxEnd = selectionEnd
                    }
                }
            } else if (foundOverlap) {
                break
            }
        }
        await context.delete(minBegin, maxEnd, editor)
    }

    static async applySmartCaretDelete(editor: TextEditor, direction: Direction) {
        const { document, selection } = editor
        const offset = document.offsetAt(selection.active)
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            await this.applyCaretDelete(editor, direction, DocumentContext.newInstance(document))
            return
        }
        const { tokens, text, context } = docInfo
        let idx = Token.findNearest(tokens, offset, direction)
        if (idx === -1) {
            // no tokens; delete all whitespace
            await context.delete(0, text.length, editor)
            return
        }
        let tok = tokens[idx]
        if (direction === 'left') {
            if (offset === tok.begin && idx !== 0) {
                // cursor directly before token; backspace should target previous token
                idx -= 1
                tok = tokens[idx]
            }
        } else if (tok.end < offset) {
            // no tokens right of cursor; delete trailing whitespace
            const tape = Tape.over(text, offset)
            tape.putBack(ch => ch === '\n' || ch === '\r' || Tape.isWs(ch))
            await context.delete(tape.pos + 1, text.length, editor)
            return
        }
        if (direction === 'left' && tok.begin > offset) {
            // no tokens left of cursor; delete leading whitespace
            const tape = Tape.over(text, offset)
            tape.consume(ch => ch === '\n' || ch === '\r' || Tape.isWs(ch))
            await context.delete(0, tape.pos, editor)
            return
        }
        const deletedBegin = direction === 'left' ? offset - 1 : offset
        if (
            Token.isEditable(tok.kind) ||
            tok.isBetweenQuotes(text, deletedBegin, deletedBegin + 1)
        ) {
            await this.applyCaretDelete(editor, direction, context)
            return
        }
        if (tok.isQuoted() && tok.begin < offset && offset < tok.end) {
            // inside a literal, but a quote would be removed
            await context.delete(tok.begin, tok.end, editor)
            return
        }
        // between tokens; perform deletion between lines also
        const bracket = this.partAt(docInfo, tok, deletedBegin)
        const match = this.findMatch(docInfo, idx, bracket)
        if (match) {
            // includes any whitespace between the cursor and the bracket
            const begin = Math.min(bracket.begin, match.begin, offset)
            const end = Math.max(bracket.end, match.end, offset)
            await context.delete(begin, end, editor)
            return
        }
        if (direction === 'left') {
            // preserve leading whitespace for indentation
            const tape = Tape.over(text, offset)
            const ws = tape.consumeWs().length
            if (tape.isAtLineSep()) {
                // no tokens right of cursor in current line; delete trailing whitespace
                await context.delete(tok.begin, offset + ws, editor)
                return
            }
            await context.delete(tok.begin, offset, editor)
            return
        }
        const tape = Tape.over(text, tok.end)
        const ws = tape.consumeWs().length
        if (tape.isAtLineSep()) {
            // deleting token leaves cursor at end of line; strip leading whitespace
            await context.delete(offset, tok.end + ws, editor)
            return
        }
        await context.delete(offset, tok.end, editor)
    }

    /** Returns the part of the token nearest to the offset, such as one half of `>>`. */
    private static partAt({ langInfo }: DocumentInfo<string>, tok: Token, offset: number): Token {
        const parts = langInfo.language.split(tok) ?? [tok]
        return parts.find(e => offset < e.end) ?? parts.at(-1)!
    }

    /**
     * Returns the bracket that matches the given one, or `undefined` if there is none.
     *
     * @param bracket The token at the index, or a part of it.
     */
    private static findMatch(
        { langInfo, tokens }: DocumentInfo<string>,
        idx: number,
        bracket: Token,
    ): Token | undefined {
        if (bracket.isAngleBracket()) {
            return langInfo.language.findAngleBracket(tokens, idx, bracket)
        }
        return bracket.isOpenBracket()
            ? tokens[bracket.findCloseBracket(tokens, idx + 1)]
            : tokens[bracket.findOpenBracket(tokens, idx - 1)]
    }

    /**
     * Since we have overriden the default `deleteLeft` and `deleteRight`
     * commands, we must re-implement deleting a single character.
     *
     * Like the original commands, consecutive deletions in the same direction are undone at once.
     */
    static async applyCaretDelete(
        editor: TextEditor,
        direction: Direction,
        rel: DocumentContext,
    ): Promise<void> {
        const { document, selection } = editor
        const cursor = document.offsetAt(selection.active)
        const begin = direction === 'left' ? cursor - 1 : cursor
        const isConsecutive =
            this.lastCaretDelete?.isContinuedBy(document, cursor, direction) ?? false
        const undoStops = { undoStopBefore: !isConsecutive, undoStopAfter: false }
        if (await rel.delete(begin, begin + 1, editor, undoStops)) {
            this.lastCaretDelete = CaretDelete.newInstance(document, begin, direction)
        }
    }
}

export default TextDeletionService
