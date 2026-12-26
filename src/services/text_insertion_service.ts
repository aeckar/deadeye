import log from '@/logger'
import { Completion, CompletionContext, CompletionStrategy } from '@/schema/completions'
import DocumentInfoService from '@/services/document_info_service'
import LanguageInfoService from '@/services/language_info_service'
import {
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
} from 'vscode'

/**
 * Provides an interface to the current completion strategy,
 * as well as methods to apply it when the associated completion is triggered.
 */
class TextInsertionService {
    private static isActive = false
    private static _strategy?: CompletionStrategy

    /** Resolves once every key typed so far has been handled. */
    private static lastKey: Promise<void> = Promise.resolve()

    private static targetDecoration = window.createTextEditorDecorationType({
        borderColor: new ThemeColor('editorInfo.foreground'),
        border: '1px solid',
        borderRadius: '3px',
        color: new ThemeColor('editorInfo.foreground'),
    })

    static get strategy(): CompletionStrategy {
        return this._strategy!
    }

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
                    const strategy = TextInsertionService._strategy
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
        const strategy = this._strategy
        const trigger = strategy?.trigger
        if (strategy && (trigger === '' || trigger === keyIn)) {
            this._strategy = undefined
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
        if (updated && this._strategy) {
            editor.setDecorations(this.targetDecoration, [this._strategy.completion.target])
        }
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
                    this._strategy = CompletionStrategy.newInstance(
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
        return applied
    }

    static cancelCompletion(editor: TextEditor) {
        const strategy = this._strategy
        if (strategy && editor.selection.active.isEqual(strategy.pos)) {
            // waiting for insertion of pressed key
            return
        }
        this._strategy = undefined
        editor.setDecorations(this.targetDecoration, []) // reset decorations
    }
}

export default TextInsertionService
