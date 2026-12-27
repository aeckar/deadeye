import LanguageInfo from '@/language_info'
import log from '@/logger'
import { Token } from '@/schema/syntax'
import Scope from '@/scope'
import { IntervalTree } from '@/services/interval_tree_service'
import Tape from '@/tape'
import { DocumentContext } from '@/utils/vscode'
import { LogLevel, TextDocument, TextDocumentContentChangeEvent } from 'vscode'

export type AsiResolver = (tokens: Token[]) => void

/** Contains a cache of useful information for a given text document. */
class DocumentInfo<ScopeKind extends string> {
    private _tokens: Token[] | null = null
    private _scopes: IntervalTree<Scope<ScopeKind>> | null = null
    private _text: string | null = null
    private _version: number

    /** Persistent document context object, cached to reduce garbage collection. */
    readonly context: DocumentContext

    private constructor(
        readonly document: TextDocument,
        readonly langInfo: LanguageInfo<ScopeKind>,
    ) {
        this._version = document.version
        this.context = DocumentContext.newInstance(document)
    }

    static newInstance<ScopeKind extends string>(
        document: TextDocument,
        langInfo: LanguageInfo<ScopeKind>,
    ): DocumentInfo<ScopeKind> {
        return new this<ScopeKind>(document, langInfo)
    }

    /** The exact version of the content buffer, including undo/redo. */
    get version(): number {
        return this._version
    }

    /** Returns the entire source code as a string */
    get text(): string {
        if (this._text === null) {
            this._text = this.document.getText()
        }
        return this._text
    }

    /** Returns an array of every token in this file. */
    get tokens(): readonly Token[] {
        if (!this._tokens) {
            const text = this.text // rehydrated
            const beginTime = performance.now()
            const { language, asi } = this.langInfo
            this._tokens = language.tokenize(text)
            const t = (performance.now() - beginTime).toFixed(2)
            if (log.logLevel === LogLevel.Info) {
                log.info(
                    `${this.document.fileName}: Parsed ${this._tokens.length} tokens in ${t}ms `,
                )
            }
            if (asi) {
                asi(this._tokens)
            }
        }
        return this._tokens
    }

    /** Returns an interval tree of every found scope in this file. */
    get scopes(): IntervalTree<Scope<ScopeKind>> {
        if (!this._scopes) {
            const tokens = this.tokens // rehydrated
            const beginTime = performance.now()
            this._scopes = this.langInfo.scopes.extractScopes(tokens)
            const t = (performance.now() - beginTime).toFixed(2)
            if (log.logLevel === LogLevel.Info) {
                log.info(
                    `${this.document.fileName}: Parsed ${this._scopes.items.length} scopes in ${t}ms `,
                )
            }
        }
        return this._scopes
    }

    registerChanges(changes: readonly TextDocumentContentChangeEvent[]) {
        this._text = null
        this._scopes = null
        this._version = this.document.version
        if (!this._tokens) {
            return // nothing cached yet, so the next read tokenizes from scratch
        }
        const text = this.text // rehydrated
        let minEditBegin = text.length
        for (const change of changes) {
            if (change.rangeOffset < minEditBegin) {
                minEditBegin = change.rangeOffset
            }
        }
        const tokens = this._tokens // stale
        let resumeIdx = tokens.length // only new tokens follow, unless one is affected below
        // linear search is fast enough here, since tokenization costs far more
        for (let idx = 0; idx < tokens.length; ++idx) {
            // an unknown token may be an unclosed literal, which the edit might close
            if (tokens[idx].isUnknown || tokens[idx].end >= minEditBegin) {
                resumeIdx = idx
                break
            }
        }
        while (resumeIdx > 0 && tokens[resumeIdx - 1].end === tokens[resumeIdx]?.begin) {
            resumeIdx -= 1 // may be the prefix of a literal, such as `br#` in `br#"a"#`
        }
        const resumeOffset = tokens[resumeIdx - 1]?.end ?? 0
        tokens.length = resumeIdx
        const lang = this.langInfo.language
        const beginTime = performance.now()
        lang.tokenize(Tape.over(text, resumeOffset, lang.idRule), tokens)
        const t = (performance.now() - beginTime).toFixed(2)
        if (log.logLevel === LogLevel.Info) {
            log.info(
                `${this.document.fileName}: Parsed ${tokens.length - resumeIdx} tokens in ${t}ms `,
            )
        }
    }

    /** Returns an array of scopes at this offset, sorted by their begin index. */
    selectScopes(offset: number): Scope<ScopeKind>[] {
        return this.scopes.search([offset, offset + 1]).sort((a, b) => a.begin - b.begin)
    }
}

export default DocumentInfo
