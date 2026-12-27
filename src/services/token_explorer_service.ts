import DocumentInfo from '@/document_info'
import { Token } from '@/schema/syntax'
import DocumentInfoService from '@/services/document_info_service'
import { ExplorerDataProvider, registerExplorer } from '@/utils/explorer'
import {
    Event,
    EventEmitter,
    ExtensionContext,
    ProviderResult,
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
class TokenTreeItem extends TreeItem {
    private constructor(
        readonly tok: Token,
        docInfo: DocumentInfo<string>,
        idx: number,
    ) {
        const slice = docInfo.text.slice(tok.begin, tok.end)
        super(slice, TreeItemCollapsibleState.None)
        this.description = `${idx}. ${tok.kind}`
        this.tooltip = tok.toString() // complete information
        this.command = {
            command: 'deadeye.tokenExplorer.jumpTo',
            title: 'Jump to token',
            arguments: [tok],
        }
    }

    static newInstance(tok: Token, docInfo: DocumentInfo<string>, idx: number): TokenTreeItem {
        return new this(tok, docInfo, idx)
    }
}

class TokenTreeDataProvider implements ExplorerDataProvider<TokenTreeItem> {
    private _onDidChangeTreeData = new EventEmitter<void>()
    private items: TokenTreeItem[] = []

    // override
    readonly onDidChangeTreeData: Event<void> = this._onDidChangeTreeData.event

    // override
    getParent(_: TokenTreeItem): ProviderResult<TokenTreeItem> {
        return undefined
    }

    // override
    getTreeItem(element: TokenTreeItem): TreeItem {
        return element
    }

    // override
    getChildren(): TokenTreeItem[] {
        if (this.items.length === 0) {
            this.items = this.buildItemTree()
        }
        return this.items
    }

    refresh() {
        this.items = []
        this._onDidChangeTreeData.fire()
    }

    private buildItemTree(): TokenTreeItem[] {
        const document = window.activeTextEditor?.document
        if (!document) {
            return []
        }
        const docInfo = DocumentInfoService.get(document)
        if (!docInfo) {
            return []
        }
        return docInfo.tokens.map((e, idx) => TokenTreeItem.newInstance(e, docInfo, idx))
    }

    /** Tokens are non-overlapping and sorted by `begin`, so binary search is safe. */
    // override
    itemAt(offset: number): TokenTreeItem | undefined {
        let lowIdx = 0
        let highIdx = this.items.length - 1
        while (lowIdx <= highIdx) {
            const midIdx = (lowIdx + highIdx) >> 1
            const tok = this.items[midIdx].tok
            if (offset < tok.begin) {
                highIdx = midIdx - 1
                continue
            }
            if (offset >= tok.end) {
                lowIdx = midIdx + 1
                continue
            }
            return this.items[midIdx]
        }
        return highIdx >= 0 ? this.items[highIdx] : undefined // fallback to closest to the left
    }
}

class TokenExplorerService {
    private static isActive = false
    private static treeDataProvider = new TokenTreeDataProvider()

    private constructor() {}

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await DocumentInfoService.start(ctx)
        registerExplorer(ctx, 'tokenExplorer', this.treeDataProvider)
    }
}

export default TokenExplorerService
