import DocumentInfo from '@/document_info'
import { UnknownScopeKind } from '@/schema/scopes'
import Scope from '@/scope'
import DocumentInfoService from '@/services/document_info_service'
import { ExplorerDataProvider, registerExplorer } from '@/utils/explorer'
import {
    Event,
    EventEmitter,
    ExtensionContext,
    TextDocument,
    TreeItem,
    TreeItemCollapsibleState,
    window,
} from 'vscode'

/**
 * # Implementation
 *
 * Tree items should not have symbol icons, since they may be ambiguous
 * when shown next to matched lexemes.
 */
class ScopeTreeItem extends TreeItem {
    readonly children: ScopeTreeItem[] = []

    private constructor(
        readonly scope: Scope<UnknownScopeKind>,
        readonly parent: ScopeTreeItem | undefined,
        docInfo: DocumentInfo<string>,
    ) {
        const marker = docInfo.tokens[scope.markerIdx]
        const markerSlice = docInfo.text.slice(marker.begin, marker.end)
        super(markerSlice, TreeItemCollapsibleState.None)
        this.description = scope.kind
        this.tooltip = scope.toString() // complete information
        this.command = {
            command: 'deadeye.scopeExplorer.jumpTo',
            title: 'Jump to scope',
            arguments: [scope],
        }
    }

    static newInstance(
        scope: Scope<UnknownScopeKind>,
        parent: ScopeTreeItem | undefined,
        docInfo: DocumentInfo<string>,
    ): ScopeTreeItem {
        return new this(scope, parent, docInfo)
    }
}

class ScopeTreeDataProvider implements ExplorerDataProvider<ScopeTreeItem> {
    private _onDidChangeTreeData = new EventEmitter<void>()
    private roots: ScopeTreeItem[] = []

    // override
    readonly onDidChangeTreeData: Event<void> = this._onDidChangeTreeData.event

    // override
    getParent(element: ScopeTreeItem): ScopeTreeItem | undefined {
        return element.parent
    }

    // override
    getChildren(element?: ScopeTreeItem): ScopeTreeItem[] {
        if (element) {
            return element.children
        }
        if (this.roots.length === 0) {
            const document = window.activeTextEditor?.document
            this.roots = this.getRootItems(document)
        }
        return this.roots
    }

    // override
    getTreeItem(element: ScopeTreeItem): TreeItem {
        return element
    }

    refresh() {
        this.roots = []
        this._onDidChangeTreeData.fire()
    }

    // override
    itemAt(offset: number): ScopeTreeItem | undefined {
        return this.findDeepestItem(this.roots, offset)
    }

    private getRootItems(document: TextDocument | undefined): ScopeTreeItem[] {
        if (!document) {
            return []
        }
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            return []
        }
        return ScopeTreeDataProvider.buildItemTree(docInfo.scopes.items.map(e => e.value))
    }

    private findDeepestItem(items: ScopeTreeItem[], offset: number): ScopeTreeItem | undefined {
        for (const item of items) {
            if (offset >= item.scope.begin && offset < item.scope.end) {
                return this.findDeepestItem(item.children, offset) ?? item
            }
        }
        for (const item of items) {
            // fallback to closest to the left (captures last index)
            if (offset >= item.scope.begin && offset <= item.scope.end) {
                return this.findDeepestItem(item.children, offset) ?? item
            }
        }
        return undefined
    }

    /** Transforms a flat, properly-nested interval list into a tree via a stack sweep. */
    private static buildItemTree<K extends string>(scopes: Scope<K>[]): ScopeTreeItem[] {
        const sorted = [...scopes].sort((a, b) =>
            a.begin === b.begin ? b.end - a.end : a.begin - b.begin,
        )
        const roots: ScopeTreeItem[] = []
        const stack: ScopeTreeItem[] = []
        const document = window.activeTextEditor?.document
        if (!document) {
            return []
        }
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            return []
        }
        for (const scope of sorted) {
            while (stack.length !== 0 && stack[stack.length - 1].scope.end <= scope.begin) {
                stack.pop()
            }
            const parentNode = stack[stack.length - 1]
            const node = ScopeTreeItem.newInstance(scope, parentNode, docInfo)
            if (parentNode) {
                parentNode.children.push(node)
            } else {
                roots.push(node)
            }
            stack.push(node)
        }

        roots.forEach(fixCollapsibleState)
        return roots

        function fixCollapsibleState(node: ScopeTreeItem) {
            node.collapsibleState =
                node.children.length === 0
                    ? TreeItemCollapsibleState.None
                    : TreeItemCollapsibleState.Collapsed
            node.children.forEach(fixCollapsibleState)
        }
    }
}

class ScopeExplorerService {
    private static isActive = false
    private static treeDataProvider = new ScopeTreeDataProvider()

    private constructor() {}

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await DocumentInfoService.start(ctx)
        registerExplorer(ctx, 'scopeExplorer', this.treeDataProvider)
    }
}

export default ScopeExplorerService
