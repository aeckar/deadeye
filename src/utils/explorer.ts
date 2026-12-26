//! Utilities for tree views that display the contents of the active document.
import log from '@/logger'
import { Span } from '@/utils/strings'
import { DocumentContext, onDidChangeActiveDocument } from '@/utils/vscode'
import { commands, ExtensionContext, TextEditor, TreeDataProvider, window, workspace } from 'vscode'

/** Provides the items of a tree view passed to {@link registerExplorer}. */
export interface ExplorerDataProvider<T> extends TreeDataProvider<T> {
    /** Discards every item, so that they are derived again once requested. */
    refresh(): void

    /** Returns the item at the offset, if there is one and items have been derived. */
    itemAt(offset: number): T | undefined
}

/**
 * Creates the tree view with the given ID, and keeps it up to date with the active document.
 *
 * Also registers the command `deadeye.<viewId>.jumpTo`, which selects the text covered by an item.
 *
 * Should be called after `DocumentInfoService.start`,
 * so that document information is updated before the explorer is refreshed.
 */
export function registerExplorer<T>(
    ctx: ExtensionContext,
    viewId: string,
    treeDataProvider: ExplorerDataProvider<T>,
) {
    const treeView = window.createTreeView(viewId, { treeDataProvider })
    ctx.subscriptions.push(
        // Derive tree data from tree view
        treeView,

        // Jump to item in active document
        commands.registerCommand(`deadeye.${viewId}.jumpTo`, (span: Span) => {
            const editor = window.activeTextEditor
            if (!editor) {
                return
            }
            const context = DocumentContext.newInstance(editor.document)
            editor.selection = context.selection(span.begin, span.end)
            editor.revealRange(context.range(span.begin, span.end))
        }),

        // Refresh on edits in active document
        workspace.onDidChangeTextDocument(event => {
            if (event.document === window.activeTextEditor?.document) {
                treeDataProvider.refresh()
            }
        }),

        // Refresh on active document change
        onDidChangeActiveDocument(editor => {
            treeDataProvider.refresh()
            catchUp(editor)
        }),

        // Follow the cursor
        window.onDidChangeTextEditorSelection(event => follow(event.textEditor)),

        // Catch up with the cursor once shown again
        treeView.onDidChangeVisibility(() => catchUp(window.activeTextEditor)),
    )

    /** Selects the item at the cursor, even if the items have not been derived yet. */
    function catchUp(editor: TextEditor | undefined) {
        if (treeView.visible) {
            treeDataProvider.getChildren() // cached until the next refresh
        }
        follow(editor)
    }

    function follow(editor: TextEditor | undefined) {
        // revealing an item also opens the tree view, so ignore if hidden
        if (!treeView.visible || !editor || editor !== window.activeTextEditor) {
            return
        }
        const item = treeDataProvider.itemAt(editor.document.offsetAt(editor.selection.active))
        if (!item) {
            return
        }
        treeView.reveal(item, { select: true, focus: false, expand: true }).then(undefined, e => {
            // expected if items are refreshed before this one is revealed
            log.debug(`Could not reveal item in '${viewId}': ${e}`)
        })
    }
}
