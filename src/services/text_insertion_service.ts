import log from '@/logger'
import {
    Completion,
    CompletionAction,
    CompletionContext,
    CompletionStrategy,
} from '@/schema/completions'
import DocumentInfoService from '@/services/document_info_service'
import LanguageInfoService from '@/services/language_info_service'
import {
    CodeAction,
    commands,
    ExtensionContext,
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

    /** Resolves once every key typed so far has been handled. */
    private static lastKey: Promise<void> = Promise.resolve()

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
            // Keys are handled one at a time, since the document and selection
            // are outdated until the previous key has been inserted.
            commands.registerCommand('type', (args: { text: string }) => {
                this.lastKey = this.lastKey
                    .then(() => this.handleKey(args))
                    .catch(e => log.error(`Exception while typing: ${e}`))
                return this.lastKey
            }),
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
