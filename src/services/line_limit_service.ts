import log from '@/logger'
import { LineBreakConfig } from '@/schema/line_breaks'
import LanguageInfoService from '@/services/language_info_service'
import { ExtensionContext, TextDocument, Uri, window, workspace } from 'vscode'

/**
 * Finds the maximum length of a line, in order of precedence:
 * 1. The nearest configuration file of the formatter, such as `rustfmt.toml`
 * 2. The first ruler in the settings of the editor
 */
class LineLimitService {
    private static isActive = false

    /**
     * The limits specified by configuration files by language and folder,
     * cached so that files are not read while typing.
     *
     * Is `null` if there is none, or until it has been read.
     */
    private static limits = new Map<string, number | null>()

    private constructor() {}

    static async start(ctx: ExtensionContext) {
        if (this.isActive) {
            return
        }
        this.isActive = true
        await LanguageInfoService.start()
        ctx.subscriptions.push(
            workspace.onDidOpenTextDocument(document => this.get(document)),
            workspace.onDidSaveTextDocument(document => this.reset(document.uri)),
        )
        for (const [_, { lineBreaks }] of LanguageInfoService.select('')) {
            for (const file of lineBreaks?.configFiles ?? []) {
                const watcher = workspace.createFileSystemWatcher(`**/${file}`)
                ctx.subscriptions.push(
                    watcher,
                    watcher.onDidCreate(uri => this.reset(uri)),
                    watcher.onDidChange(uri => this.reset(uri)),
                    watcher.onDidDelete(uri => this.reset(uri)),
                )
            }
        }
        for (const { document } of window.visibleTextEditors) {
            this.get(document)
        }
    }

    /** Returns the maximum length of a line, or `null` if there is none. */
    static get(document: TextDocument): number | null {
        const { languageId } = document
        const config = LanguageInfoService.get(languageId)?.lineBreaks
        if (!config) {
            return null
        }
        const folder = folderOf(document)
        if (folder) {
            const key = `${languageId}:${folder}`
            const limit = this.limits.get(key)
            if (limit === undefined) {
                this.limits.set(key, null)
                void this.load(key, folder, config)
            } else if (limit !== null) {
                return limit
            }
        }
        const rulers = workspace
            .getConfiguration('editor', document)
            .get<(number | { column: number })[]>('rulers')
        const ruler = rulers?.[0]
        return (typeof ruler === 'object' ? ruler?.column : ruler) ?? null
    }

    private static async load(key: string, folder: Uri, config: LineBreakConfig): Promise<void> {
        const { limits } = this
        const limit = await findLimit(folder, config)
        if (limits === this.limits) {
            limits.set(key, limit) // no file has changed since
        }
    }

    /** Discards every limit if the given file may specify one. */
    private static reset(uri: Uri) {
        for (const [_, { lineBreaks }] of LanguageInfoService.select('')) {
            if (lineBreaks?.configFiles.some(e => uri.path.endsWith(`/${e}`))) {
                this.limits = new Map()
                window.visibleTextEditors.forEach(e => this.get(e.document))
                return
            }
        }
    }
}

/** Returns the folder where the search for a configuration file begins. */
function folderOf(document: TextDocument): Uri | undefined {
    return document.isUntitled
        ? workspace.workspaceFolders?.[0]?.uri
        : Uri.joinPath(document.uri, '..')
}

/** Only the nearest configuration file is used, even if it does not specify a limit. */
async function findLimit(folder: Uri, config: LineBreakConfig): Promise<number | null> {
    while (true) {
        for (const file of config.configFiles) {
            let contents: string
            try {
                const bytes = await workspace.fs.readFile(Uri.joinPath(folder, file))
                contents = new TextDecoder().decode(bytes)
            } catch {
                continue // does not exist
            }
            const limit = config.readLimit(contents) ?? null
            log.info(`Line limit in ${folder.path}/${file}: ${limit}`)
            return limit
        }
        const parent = Uri.joinPath(folder, '..')
        if (parent.path === folder.path) {
            return null
        }
        folder = parent
    }
}

export default LineLimitService
