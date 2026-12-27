import log from '@/logger'
import {
    Completion,
    CompletionAction,
    CompletionContext,
    CompletionStrategy,
} from '@/schema/completions'
import { lineBreaks } from '@/schema/line_breaks'
import DocumentInfoService from '@/services/document_info_service'
import LanguageInfoService from '@/services/language_info_service'
import LineLimitService from '@/services/line_limit_service'
import { INDENT_SIZE } from '@/utils/constants'
import { enqueueKey } from '@/utils/key_queue'
import {
    CodeAction,
    commands,
    EndOfLine,
    ExtensionContext,
    Hover,
    languages,
    Position,
    Selection,
    SnippetString,
    TextDocument,
    TextDocumentChangeReason,
    TextEditor,
    ThemeColor,
    window,
    workspace,
    WorkspaceEdit,
} from 'vscode'

/** How long to wait for another extension in milliseconds, since typing is paused meanwhile. */
const ACTION_TIMEOUT = 2000

/** How many broken lines are remembered in case they are undone. */
const MAX_BROKEN_LINES = 100

/** A line before it was broken. */
type BrokenLine = {
    readonly document: TextDocument
    readonly line: number
    readonly text: string

    /** The text before the cursor. */
    readonly prefix: string
}

/**
 * Keeps track of the current completion strategy,
 * and applies it when the associated completion is triggered.
 */
class TextInsertionService {
    private static isActive = false
    private static strategy: CompletionStrategy | null = null

    private static brokenLines: BrokenLine[] = []

    /** Lines that were restored by the user, so should not be broken again. */
    private static restoredLines: BrokenLine[] = []

    /** If the document still has this version, a space or line break is ignored. */
    private static skipWs: { document: TextDocument; version: number } | null = null

    /**
     * The text after the cursor in the last broken line, which may begin with closing brackets.
     *
     * VS Code only types over brackets that it closed itself, but breaking the line resets this.
     */
    private static closers: { document: TextDocument; line: number; text: string } | null = null

    private static targetDecoration = window.createTextEditorDecorationType({
        borderColor: new ThemeColor('editorInfo.foreground'),
        border: '1px solid',
        borderRadius: '3px',
        color: new ThemeColor('editorInfo.foreground'),
    })

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await DocumentInfoService.start(ctx)
        await LanguageInfoService.start()
        await LineLimitService.start(ctx)
        ctx.subscriptions.push(
            // Cancel completion on selection change
            window.onDidChangeTextEditorSelection(event => {
                TextInsertionService.cancelCompletion(event.textEditor)
            }),

            // Do not break lines again once this is undone
            workspace.onDidChangeTextDocument(({ document, reason }) => {
                if (reason === TextDocumentChangeReason.Undo) {
                    const restored = this.brokenLines.filter(
                        e =>
                            e.document === document &&
                            e.line < document.lineCount &&
                            e.text === document.lineAt(e.line).text,
                    )
                    this.restoredLines.push(...restored)
                    this.restoredLines.splice(0, this.restoredLines.length - MAX_BROKEN_LINES)
                }
            }),

            // Prepare completion on keystroke
            //
            // Prefer low-level command to `onDidChangeActiveTextEditor` listener
            // for optimal recognition of fast keystroke combos.
            commands.registerCommand('type', (args: { text: string }) =>
                enqueueKey(() => this.handleKey(args)),
            ),
            languages.registerHoverProvider('*', {
                provideHover(_, position) {
                    const strategy = TextInsertionService.strategy
                    if (!strategy?.completion.target.contains(position)) {
                        return null
                    }

                    return new Hover([strategy.family.docs, strategy.preview()])
                },
            }),
        )
    }

    private static async handleKey(args: { text: string }): Promise<void> {
        const editor = window.activeTextEditor
        if (!editor) {
            return
        }
        const keyIn = args.text
        const strategy = this.strategy
        if (strategy?.trigger === keyIn) {
            this.strategy = null
            // the cursor may not move, so do not rely on `cancelCompletion`
            editor.setDecorations(this.targetDecoration, [])
            if (await this.runCompletion(editor, strategy.completion)) {
                return
            }
            log.warn('Completion could not be applied; inserting its trigger instead')
        }
        const canComplete =
            keyIn.length === 1 && editor.selections.length === 1 && editor.selection.isEmpty
        if (editor.selections.length === 1 && editor.selection.isEmpty) {
            if ((await this.breakLine(editor, keyIn)) || this.typeOver(editor, keyIn)) {
                return
            }
        }
        const updated = canComplete && this.updateStrategy(editor, keyIn)
        // replaces selections, closes brackets, and supports multiple cursors
        await commands.executeCommand('default:type', args)
        if (!updated || !this.strategy) {
            return
        }
        const { completion, trigger } = this.strategy
        if (trigger === '') {
            this.strategy = null
            await this.runCompletion(editor, completion)
            return
        }
        const { target, action } = completion
        editor.setDecorations(this.targetDecoration, action ? [action.range, target] : [target])
    }

    /**
     * Breaks the current line if it would become too long, before the key is inserted.
     *
     * Returns true if the key should not be inserted.
     */
    private static async breakLine(editor: TextEditor, keyIn: string): Promise<boolean> {
        const { document } = editor
        const { skipWs } = this
        this.skipWs = null
        if (
            (keyIn === ' ' || keyIn === '\n') &&
            skipWs?.document === document &&
            skipWs.version === document.version
        ) {
            return true
        }
        try {
            const docInfo = DocumentInfoService.get(document)
            const breaker = docInfo?.langInfo.lineBreaks?.breaker
            if (!docInfo || !breaker) {
                return false
            }
            const { active } = editor.selection
            const { line } = active
            const { text } = document.lineAt(line)
            const prefix = text.slice(0, active.character)
            const isRestored = this.restoredLines.some(
                e => e.document === document && e.line === line && prefix.startsWith(e.prefix),
            )
            if (isRestored) {
                return false
            }
            const limit = LineLimitService.get(document)
            const { insertSpaces, tabSize } = editor.options
            const indent =
                insertSpaces === false ? '\t' : ' '.repeat(Number(tabSize) || INDENT_SIZE)
            const eol = document.eol === EndOfLine.CRLF ? '\r\n' : '\n'
            let cursor = document.offsetAt(active)
            let undoStopBefore = true
            const breaks = lineBreaks(breaker, isNested => ({
                text: docInfo.text,
                tokens: docInfo.tokens,
                scopesAt: offset => docInfo.selectScopes(offset),
                cursor,
                keyIn,
                limit,
                indent,
                eol,
                isNested,
            }))
            for (const found of breaks) {
                const applied = await editor.edit(
                    editBuilder => {
                        for (const { begin, end, text } of found.edits) {
                            editBuilder.replace(docInfo.context.range(begin, end), text)
                        }
                    },
                    { undoStopBefore, undoStopAfter: false }, // all are undone at once
                )
                if (!applied) {
                    return false
                }
                cursor = found.cursor
                editor.selection = docInfo.context.selection(cursor)
                if (undoStopBefore) {
                    this.brokenLines.push({ document, line, text, prefix })
                    this.brokenLines.splice(0, this.brokenLines.length - MAX_BROKEN_LINES)
                    undoStopBefore = false
                }
                const { line: endLine, character } = editor.selection.active
                this.closers = {
                    document,
                    line: endLine,
                    text: document.lineAt(endLine).text.slice(character),
                }
                if (found.skipsNextWs) {
                    this.skipWs = { document, version: document.version }
                }
                if (found.skipsKey) {
                    return true
                }
            }
        } catch (e) {
            log.error(`Exception while breaking line: ${e}`)
        }
        return false
    }

    /** Moves the cursor past a closing bracket or quote instead of inserting another one. */
    private static typeOver(editor: TextEditor, keyIn: string): boolean {
        const { document, selection } = editor
        const { line, character } = selection.active
        const { closers } = this
        if (
            closers?.document !== document ||
            closers.line !== line ||
            closers.text[0] !== keyIn ||
            !')]}"\''.includes(keyIn) ||
            document.lineAt(line).text[character - 1] === '\\' || // escaped quote
            document.lineAt(line).text.slice(character) !== closers.text
        ) {
            return false
        }
        this.closers = { document, line, text: closers.text.slice(1) }
        const pos = new Position(line, character + 1)
        editor.selection = new Selection(pos, pos)
        return true
    }

    /**
     * Tests every completion resolver for the completion family of the current language.
     * If a `Completion` is returned, it is stored in a `CompletionStrategy` and recorded.
     *
     * This function is guaranteed to never throw an exception so that in the case that
     * one is thrown, the user is not prevented from editing the docuoment.
     *
     * Returns true if the strategy was updated, or false if no completion was resolved or
     * an exception was thrown at any point.
     */
    static updateStrategy(editor: TextEditor, keyIn: string): boolean {
        try {
            const { document } = editor
            const docInfo = DocumentInfoService.get(document)
            if (!docInfo) {
                return false
            }
            const active = editor.selection.active
            const cursor = new Position(active.line, active.character + 1) // adjust for key-in
            const ctx = CompletionContext.newInstance(document, keyIn, cursor, docInfo)
            const { completions } = LanguageInfoService.get(document.languageId)!
            for (const [trigger, families] of completions) {
                for (const family of families) {
                    ctx.resetLine()
                    let completion: Completion | undefined
                    try {
                        completion = family.resolver(ctx)
                    } catch (e) {
                        log.error(`Exception while resolving completion: ${e}`)
                    }
                    if (!completion) {
                        continue
                    }
                    this.strategy = CompletionStrategy.newInstance(
                        family,
                        trigger,
                        completion,
                        cursor,
                    )
                    return true
                }
            }
        } catch (e) {
            log.error(`Exception while updating strategy: ${e}`)
        }
        return false
    }

    /** Returns true if the completion was applied. */
    static async runCompletion(editor: TextEditor, completion: Completion): Promise<boolean> {
        const snippet = new SnippetString(completion.snippet)
        const applied = await editor.insertSnippet(snippet, completion.target)
        if (applied && completion.endCursorPos) {
            editor.selection = new Selection(completion.endCursorPos, completion.endCursorPos)
        }
        if (!applied || !completion.action) {
            return applied
        }
        const { version } = editor.document
        if (await this.runAction(editor, completion.action)) {
            return true
        }
        window.setStatusBarMessage(
            'Deadeye: Refactoring unavailable. The language server may still be loading',
            5000,
        )
        if (editor === window.activeTextEditor && editor.document.version === version) {
            await commands.executeCommand('undo') // restore shorthand
        }
        return false
    }

    /** Returns true if the code action was found and applied. */
    private static async runAction(editor: TextEditor, action: CompletionAction): Promise<boolean> {
        const { document } = editor
        const { uri, version } = document
        try {
            const found = await withTimeout(
                commands.executeCommand<CodeAction[]>(
                    'vscode.executeCodeActionProvider',
                    uri,
                    action.range,
                    action.kind,
                ),
            )
            for (const codeAction of found ?? []) {
                const command = action.resolver(codeAction)
                if (command) {
                    await withTimeout(
                        commands.executeCommand(command.command, ...(command.arguments ?? [])),
                    )
                    if (document.version === version) {
                        return false // took too long, or had no effect
                    }
                    if (action.name !== undefined) {
                        await this.renameSymbol(editor, action.name)
                    }
                    return true
                }
            }
        } catch (e) {
            log.error(`Exception while running code action: ${e}`)
        }
        return false
    }

    /** Renames the symbol at the cursor, along with every reference to it. */
    private static async renameSymbol(editor: TextEditor, name: string): Promise<void> {
        try {
            const edit = await withTimeout(
                commands.executeCommand<WorkspaceEdit>(
                    'vscode.executeDocumentRenameProvider',
                    editor.document.uri,
                    editor.selection.active,
                    name,
                ),
            )
            if (edit) {
                await workspace.applyEdit(edit)
            }
        } catch (e) {
            log.error(`Exception while renaming symbol: ${e}`) // keep the default name
        }
    }

    static cancelCompletion(editor: TextEditor) {
        const strategy = this.strategy
        if (strategy && editor.selection.active.isEqual(strategy.pos)) {
            // waiting for insertion of pressed key
            return
        }
        this.strategy = null
        editor.setDecorations(this.targetDecoration, []) // reset decorations
    }
}

/** Resolves to `undefined` if the operation takes too long. */
async function withTimeout<T>(operation: Thenable<T>): Promise<T | undefined> {
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<undefined>(resolve => {
        timer = setTimeout(() => resolve(undefined), ACTION_TIMEOUT)
    })
    try {
        return await Promise.race([operation, timeout])
    } finally {
        clearTimeout(timer)
    }
}

export default TextInsertionService
