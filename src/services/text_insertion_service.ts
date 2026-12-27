import log from '@/logger'
import {
    Completion,
    CompletionAction,
    CompletionContext,
    CompletionStrategy,
} from '@/schema/completions'
import { findEdit, KeyEdit, keyEdits, LineEdit } from '@/schema/key_edits'
import DocumentInfoService from '@/services/document_info_service'
import LanguageInfoService from '@/services/language_info_service'
import LineLimitService from '@/services/line_limit_service'
import { bracketRules } from '@/utils/bracket_keys'
import { INDENT_SIZE } from '@/utils/constants'
import { enqueueKey } from '@/utils/key_queue'
import { DocumentContext } from '@/utils/vscode'
import {
    CodeAction,
    commands,
    EndOfLine,
    ExtensionContext,
    extensions,
    Hover,
    languages,
    Position,
    Selection,
    SnippetString,
    TextDocument,
    TextEditor,
    ThemeColor,
    window,
    workspace,
    WorkspaceEdit,
} from 'vscode'

/** An edit made by a rule, and what is needed to revert it. */
class LastEdit {
    private version: number

    private constructor(
        private readonly document: TextDocument,
        private readonly keyIn: string,
        private readonly skipsNext: string,
        private readonly isRevertible: boolean,
        private cursor: number,

        /** The text before the edit was made. */
        readonly oldText: string,
        readonly oldCursor: number,
    ) {
        this.version = document.version
    }

    static newInstance(
        document: TextDocument,
        keyIn: string,
        found: KeyEdit,
        oldText: string,
        oldCursor: number,
    ): LastEdit {
        const { skipsNext = '', isRevertible = false, cursor } = found
        return new this(document, keyIn, skipsNext, isRevertible, cursor, oldText, oldCursor)
    }

    /** Returns true if the document was not changed by anything else since. */
    isCurrent(document: TextDocument): boolean {
        return this.document === document && this.version === document.version
    }

    /** Returns true if this key does nothing if typed directly after the edit. */
    ignores(keyIn: string): boolean {
        return this.skipsNext.includes(keyIn)
    }

    /** Returns true if typing this key directly after the edit reverts it. */
    isRevertedBy(keyIn: string, cursor: number): boolean {
        return this.isRevertible && this.keyIn === keyIn && this.cursor === cursor
    }

    /** Must be called after the key itself is also inserted. */
    addKey() {
        this.version = this.document.version
        this.cursor += this.keyIn.length
    }
}

/** How long to wait for another extension in milliseconds, since typing is paused meanwhile. */
const ACTION_TIMEOUT = 2000

/**
 * Keeps track of the current completion strategy,
 * and applies it when the associated completion is triggered.
 */
class TextInsertionService {
    private static isActive = false
    private static strategy: CompletionStrategy | null = null

    /** The last edit made by a rule, until another key is typed. */
    private static lastEdit: LastEdit | null = null

    private static readonly targetDecoration = window.createTextEditorDecorationType({
        borderColor: new ThemeColor('editorInfo.foreground'),
        border: '1px solid',
        borderRadius: '3px',
        color: new ThemeColor('editorInfo.foreground'),
    })

    private constructor() {}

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

            // Prepare completion on keystroke
            //
            // Prefer low-level command to `onDidChangeActiveTextEditor` listener
            // for optimal recognition of fast keystroke combos.
            commands.registerCommand('type', (args: { text: string }) =>
                enqueueKey(() => this.handleKey(args)),
            ),
            languages.registerHoverProvider('*', {
                provideHover(_, position): Hover | null {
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
        }
        const canComplete =
            keyIn.length === 1 && editor.selections.length === 1 && editor.selection.isEmpty
        if (editor.selections.length === 1 && editor.selection.isEmpty) {
            if (await this.applyRules(editor, keyIn)) {
                return
            }
        } else {
            this.lastEdit = null
        }
        const updated = canComplete && this.updateStrategy(editor, keyIn)
        // replaces selections, closes brackets, and supports multiple cursors
        await commands.executeCommand('default:type', args)
        this.lastEdit?.addKey()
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
     * Applies the rules for this key in the current language, before the key is inserted.
     *
     * Returns true if the key should not be inserted.
     */
    private static async applyRules(editor: TextEditor, keyIn: string): Promise<boolean> {
        const { document } = editor
        const last = this.lastEdit
        this.lastEdit = null
        try {
            const docInfo = DocumentInfoService.get(document)
            if (!docInfo || keyIn.length !== 1) {
                return false
            }
            let isRepeated = false
            if (last?.isCurrent(document)) {
                if (last.ignores(keyIn)) {
                    return true
                }
                const cursor = document.offsetAt(editor.selection.active)
                if (last.isRevertedBy(keyIn, cursor)) {
                    isRepeated = await this.applyEdits(
                        editor,
                        [findEdit(docInfo.text, last.oldText)],
                        last.oldCursor,
                    )
                }
            }
            const oldText = docInfo.text
            const oldCursor = document.offsetAt(editor.selection.active)
            const limit = LineLimitService.get(document)
            const { insertSpaces, tabSize } = editor.options
            const indentSize = typeof tabSize === 'number' ? tabSize : INDENT_SIZE
            const indent = insertSpaces === false ? '\t' : ' '.repeat(indentSize)
            const eol = document.eol === EndOfLine.CRLF ? '\r\n' : '\n'
            const rules = [...(docInfo.langInfo.keys?.rules ?? []), ...bracketRules]
            const pool = keyEdits(rules, flags => ({
                ...flags,
                text: docInfo.text,
                tokens: docInfo.tokens,
                scopesAt: offset => docInfo.selectScopes(offset),
                cursor: document.offsetAt(editor.selection.active),
                keyIn,
                limit,
                indent,
                eol,
                isRepeated,
            }))
            let undoStopBefore = !isRepeated
            for (const found of pool) {
                const { edits, cursor, isMinor } = found
                undoStopBefore &&= !isMinor
                if (!(await this.applyEdits(editor, edits, cursor, undoStopBefore))) {
                    return false
                }
                undoStopBefore = false // all are undone at once
                if (found.skipsKey || found.isRevertible) {
                    this.lastEdit = LastEdit.newInstance(document, keyIn, found, oldText, oldCursor)
                }
                if (found.skipsKey) {
                    return true
                }
            }
        } catch (e) {
            log.error(`Exception while applying key rules: ${e}`)
        }
        return false
    }

    /** Returns true if the edits were applied, and the cursor was moved. */
    private static async applyEdits(
        editor: TextEditor,
        edits: readonly LineEdit[],
        cursor: number,
        undoStopBefore = true,
    ): Promise<boolean> {
        const context = DocumentContext.newInstance(editor.document)
        if (edits.length !== 0) {
            const applied = await editor.edit(
                editBuilder => {
                    for (const { begin, end, text } of edits) {
                        editBuilder.replace(context.range(begin, end), text)
                    }
                },
                { undoStopBefore, undoStopAfter: false },
            )
            if (!applied) {
                return false
            }
        }
        editor.selection = context.selection(cursor)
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
                    let completion: Completion | null = null
                    try {
                        completion = family.resolver(ctx) ?? null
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

    /** Returns true if the completion was applied. Otherwise, the user is told why. */
    static async runCompletion(editor: TextEditor, completion: Completion): Promise<boolean> {
        const { action, endCursorPos, snippet, target } = completion
        const unavailable = action && findUnavailable(action.extensionId)
        if (unavailable) {
            notifyFailure(unavailable, action)
            return false // keep shorthand
        }
        if (!(await editor.insertSnippet(new SnippetString(snippet), target))) {
            notifyFailure(
                'The file was changed at the same time, most likely by a formatter or another extension.',
                null,
            )
            return false
        }
        if (endCursorPos) {
            editor.selection = new Selection(endCursorPos, endCursorPos)
        }
        if (!action) {
            return true
        }
        const { version } = editor.document
        const culprit = await this.runAction(editor, action)
        if (culprit === null) {
            return true
        }
        if (editor === window.activeTextEditor && editor.document.version === version) {
            await commands.executeCommand('undo') // restore shorthand
        }
        notifyFailure(culprit, action)
        return false
    }

    /** Returns the most likely reason why the code action was not applied, or `null` if it was. */
    private static async runAction(
        editor: TextEditor,
        action: CompletionAction,
    ): Promise<string | null> {
        const { document } = editor
        const { uri, version } = document
        const name = extensionName(action.extensionId)
        try {
            const found = await withTimeout(
                commands.executeCommand<CodeAction[]>(
                    'vscode.executeCodeActionProvider',
                    uri,
                    action.range,
                    action.kind,
                ),
            )
            if (!found) {
                return `${name} took too long to respond. It may still be loading the project.`
            }
            for (const codeAction of found) {
                const command = action.resolver(codeAction)
                if (command) {
                    await withTimeout(
                        commands.executeCommand(command.command, ...(command.arguments ?? [])),
                    )
                    if (document.version === version) {
                        return `${name} took too long to edit the file, or made no changes.`
                    }
                    await this.finishAction(editor, action)
                    return null
                }
            }
        } catch (e) {
            log.error(`Exception while running code action: ${e}`)
            return `${name} failed with an error: ${e}`
        }
        return (
            `${name} cannot refactor this code. It may still be loading the project, ` +
            'the file may not be part of one, or the code may contain an error.'
        )
    }

    /**
     * Names and corrects the result of a code action.
     *
     * Exceptions are only logged, since the code action itself was already applied.
     */
    private static async finishAction(editor: TextEditor, action: CompletionAction): Promise<void> {
        const { document } = editor
        const { active } = editor.selection // may be moved by renaming
        if (action.name !== null) {
            await this.renameSymbol(editor, action.name)
        }
        if (!action.finish) {
            return
        }
        try {
            const { edits, cursor } = action.finish(document.getText(), document.offsetAt(active))
            await this.applyEdits(editor, edits, cursor, false) // undone at once
        } catch (e) {
            log.error(`Exception while finishing code action: ${e}`)
        }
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

/** Returns the name of the extension without its publisher. */
function extensionName(extensionId: string): string {
    return extensionId.slice(extensionId.indexOf('.') + 1)
}

/** Returns the reason why the extension cannot be used, or `null` if it is running. */
function findUnavailable(extensionId: string): string | null {
    const extension = extensions.getExtension(extensionId)
    const name = extensionName(extensionId)
    if (!extension) {
        return `${name} is not installed, or is disabled in this window.`
    }
    if (!extension.isActive) {
        return `${name} is not running. It may still be starting, or found no project in this folder.`
    }
    return null
}

/**
 * Tells the user why a completion was not applied.
 *
 * Does not wait for a response, since typing is paused meanwhile.
 */
function notifyFailure(culprit: string, action: CompletionAction | null) {
    log.warn(`Completion could not be applied: ${culprit}`)
    const choice = action ? 'Show Extension' : 'Show Logs'
    window.showWarningMessage(`Completion not applied. ${culprit}`, choice).then(chosen => {
        if (chosen === undefined) {
            return
        }
        if (action) {
            commands.executeCommand('extension.open', action.extensionId)
        } else {
            log.show()
        }
    })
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
