import log from '@/logger'
import {
    Completion,
    CompletionAction,
    CompletionContext,
    CompletionStrategy,
    CursorEdit,
} from '@/schema/completions'
import DocumentInfoService from '@/services/document_info_service'
import LanguageInfoService from '@/services/language_info_service'
import { enqueueTask } from '@/utils/task_queue'
import { DocumentContext } from '@/utils/vscode'
import {
    CodeAction,
    commands,
    ExtensionContext,
    extensions,
    Hover,
    languages,
    Position,
    Selection,
    SnippetString,
    TextEditor,
    ThemeColor,
    window,
    workspace,
    WorkspaceEdit,
} from 'vscode'

/** How long to wait for another extension in milliseconds, since typing is paused meanwhile. */
const ACTION_TIMEOUT = 2000

/**
 * Keeps track of the current completion strategy,
 * and applies it when the associated completion is triggered.
 */
class TextInsertionService {
    private static isActive = false
    private static strategy: CompletionStrategy | null = null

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
        ctx.subscriptions.push(
            // Cancel completion on selection change
            window.onDidChangeTextEditorSelection(event => {
                TextInsertionService.cancelCompletion(event.textEditor)
            }),

            // Prepare completion on keystroke
            //
            // Prefer low-level command to `onDidChangeActiveTextEditor` listener
            // for optimal recognition of fast keystroke combos.
            //
            // Keys are queued, since the document is outdated
            // until the edit made by the previous key is applied.
            commands.registerCommand('type', (args: { text: string }) =>
                enqueueTask(() => this.handleKey(args)),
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
            [...keyIn].length === 1 && // emojis are two units long
            editor.selections.length === 1 &&
            editor.selection.isEmpty
        const updated = canComplete && this.updateStrategy(editor, keyIn)
        if (updated && this.strategy?.completion.consumesKey) {
            const { completion } = this.strategy
            this.strategy = null
            if (await this.runCompletion(editor, completion)) {
                return
            }
        }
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
            const cursor = new Position(active.line, active.character + keyIn.length) // adjust for key-in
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
        const { action, edit, endCursorPos, snippet, target } = completion
        const unavailable = action && findUnavailable(action.extensionId)
        if (unavailable) {
            notifyFailure(unavailable, action)
            return false // keep shorthand
        }
        const applied = edit
            ? await this.applyEdits(editor, edit)
            : await editor.insertSnippet(new SnippetString(snippet), target)
        if (!applied) {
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
            await this.applyEdits(
                editor,
                action.finish(document.getText(), document.offsetAt(active)),
                false,
            )
        } catch (e) {
            log.error(`Exception while finishing code action: ${e}`)
        }
    }

    /**
     * Applies the edits and moves the cursor. Returns true if this succeeded.
     *
     * @param isUndoStop If false, these are undone along with the last edit.
     */
    private static async applyEdits(
        editor: TextEditor,
        { edits, cursor }: CursorEdit,
        isUndoStop: boolean = true,
    ): Promise<boolean> {
        const context = DocumentContext.newInstance(editor.document)
        if (edits.length !== 0) {
            const applied = await editor.edit(
                editBuilder => {
                    for (const { begin, end, text } of edits) {
                        editBuilder.replace(context.range(begin, end), text)
                    }
                },
                { undoStopBefore: isUndoStop, undoStopAfter: isUndoStop },
            )
            if (!applied) {
                return false
            }
        }
        editor.selection = context.selection(cursor)
        editor.revealRange(editor.selection) // unlike typing, does not scroll otherwise
        return true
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
