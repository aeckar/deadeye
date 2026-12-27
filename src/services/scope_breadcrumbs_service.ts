import DocumentInfoService from '@/services/document_info_service'
import { BREADCRUMB_SEP } from '@/utils/constants'
import { onDidChangeActiveDocument } from '@/utils/vscode'
import { ExtensionContext, StatusBarAlignment, TextEditor, window } from 'vscode'

class ScopeBreadcrumbsService {
    private static isActive = false
    private static statusBarItem = window.createStatusBarItem(StatusBarAlignment.Left, 10000)

    private constructor() {}

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await DocumentInfoService.start(ctx)
        this.updateBreadcrumbs(window.activeTextEditor)
        ctx.subscriptions.push(
            // Show status bar
            this.statusBarItem,

            // Listen for cursor movement
            window.onDidChangeTextEditorSelection(e => {
                // cursors in other editors may also move, such as when a file is split
                if (e.textEditor === window.activeTextEditor) {
                    this.updateBreadcrumbs(e.textEditor)
                }
            }),

            // Listen for active document changes
            onDidChangeActiveDocument(editor => {
                this.updateBreadcrumbs(editor)
            }),
        )
        this.statusBarItem.tooltip = 'Current Scope Hierarchy'
    }

    private static updateBreadcrumbs(editor: TextEditor | undefined) {
        if (!editor) {
            // no active editor
            this.statusBarItem.hide()
            return
        }
        const { document } = editor
        const offset = document.offsetAt(editor.selection.active)
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            // unsupported language
            this.statusBarItem.hide()
            return
        }
        const breadcrumbs = docInfo.selectScopes(offset).map(e => e.kind)
        if (breadcrumbs.length === 0) {
            this.statusBarItem.hide()
            return
        }
        this.statusBarItem.text = `$(symbol-class) ${breadcrumbs.join(` ${BREADCRUMB_SEP} `)}`
        this.statusBarItem.show()
    }
}

export default ScopeBreadcrumbsService
