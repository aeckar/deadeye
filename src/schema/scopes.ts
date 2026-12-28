//! Scope registry schema and utilities.
//!
//! Unlike `scope_utils.ts`, contains logic for scope analysis.
import log from '@/logger'
import { KindSet, Syntax, Tag, Token, UnknownTokenKind } from '@/schema/syntax'
import Scope from '@/scope'
import IntervalTreeService, { IntervalTree } from '@/services/interval_tree_service'
import { entries } from '@/utils/collections'
import { BRACS, CURLIES, PARENS, TRIVIA } from '@/utils/constants'
import { beautify, getCallerName } from '@/utils/diagnostics'
import { LogLevel } from 'vscode'

// =============================================================================================
// Scope Predicates
// =============================================================================================

export type ScopePredicate = {
    (
        tokens: readonly Token[],
        idx: number,
        stream: ScopeStream<UnknownScopeKind>,
        info: ScopeInfo<UnknownScopeKind>,
    ): boolean

    /** The only tokens that can satisfy this predicate, if known. */
    readonly markers?: readonly UnknownTokenKind[]
}

/** Satisfied when any of the given tokens are the current one being pointed to. */
export function either(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    const matches: ScopePredicate = (_, __, stream) => {
        const cur = stream.cur()
        return cur !== undefined && pool.includes(cur.kind)
    }
    return Object.assign(matches, { markers: pool })
}

/**
 * Satisfied when any of the given tokens
 * is the next non-trivial token (not ending in '_COMMENT').
 */
export function eitherBefore(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    return (tokens, markerIdx) => {
        let idx = markerIdx + 1
        while (idx < tokens.length) {
            // skip trivia
            if ((TRIVIA as readonly UnknownTokenKind[]).includes(tokens[idx].kind)) {
                idx += 1
                continue
            }
            break
        }
        return idx < tokens.length && pool.includes(tokens[idx].kind)
    }
}

/**
 * Satisfied when none of the given tokens
 * is the next non-trivial token (not ending in '_COMMENT').
 */
export function noneBefore(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    const matches = eitherBefore(...pool)
    return (...args) => !matches(...args)
}

/**
 * Satisfied when any of the given tokens
 * is the previous non-trivial token (not ending in '_COMMENT').
 */
export function eitherAfter(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    const excludes = noneAfter(...pool)
    return (...args) => !excludes(...args)
}

/**
 * Satisfied when none of the given tokens
 * is the previous non-trivial token (not ending in '_COMMENT').
 */
export function noneAfter(...pool: readonly UnknownTokenKind[]): ScopePredicate {
    return (tokens, markerIdx) => {
        let idx = markerIdx - 1
        while (idx >= 0 && (TRIVIA as readonly UnknownTokenKind[]).includes(tokens[idx].kind)) {
            idx -= 1
        }
        return idx < 0 || !pool.includes(tokens[idx].kind)
    }
}

/** Satisfied when any one of the given scopes is primed. */
export function eitherPrimed(...pool: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream, info) => {
        const target = stream.unclosed.find(u => !u.isOpen && pool.some(p => p === u.query.kind))
        const result =
            target !== undefined && !(info.once && target.deactivated.includes(info.kind))
        if (info.once) {
            stream.constrainOnce(target)
        }
        return result
    }
}

/**
 * Satisfied when none of the given scopes are primed.
 *
 * Ignores scopes primed outside of the brackets enclosing the current token,
 * since the token cannot open them (e.g. `Foo {` in `if f(Foo { .. }) { .. }`).
 */
export function nonePrimed(...scopes: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream) => {
        const target = stream.unclosed.find(
            u => !u.isOpen && u.depth >= stream.depth && scopes.some(p => p === u.query.kind),
        )
        return target === undefined
    }
}

/** Satisfied when any one of the given scopes is open. */
export function eitherOpen(...pool: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream, info) => {
        const target = stream.unclosed.find(u => u.isOpen && pool.some(p => p === u.query.kind))
        const result =
            target !== undefined && !(info.once && target.deactivated.includes(info.kind))
        if (info.once) {
            stream.constrainOnce(target)
        }
        return result
    }
}

/** Satisfied when none of the given scopes are open. */
export function noneOpen(...scopes: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream) => {
        const target = stream.unclosed.find(u => u.isOpen && scopes.some(p => p === u.query.kind))
        return target === undefined
    }
}

/**
 * Satisfied when any of the given scopes is the most previous unclosed scope.
 *
 * A scope of `'*'` signifies top-level.
 */
export function eitherParent(...pool: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream, info) => {
        const top = stream.unclosed.at(-1)
        if (!top) {
            return pool.includes('*')
        }
        if (info.once) {
            stream.constrainOnce(top)
        }
        return pool.some(e => e === top.query.kind)
    }
}

/** Satisfied when none of the given scopes are the most previous unclosed scope. */
export function noneParent(...scopes: readonly UnknownScopeKind[]): ScopePredicate {
    return (_, __, stream) => {
        const top = stream.unclosed.at(-1)
        return (top !== undefined && !scopes.some(e => e === top.query.kind)) || top === undefined
    }
}

// =============================================================================================
// Scope Description
// =============================================================================================

export type UnknownScopeKind = string

/**
 * Extracts the string union containing all scope kinds from the scope registry type.
 *
 * Usage should resemble `Scopes<typeof scopes>`.
 */
export type ScopeKind<T> = T extends ScopeRegistry<infer U> ? U : never

export type BoundariesPool = (readonly [UnknownTokenKind, UnknownTokenKind] | UnknownTokenKind)[]

/** The boundaries of a scope. */
export class Boundaries {
    private constructor(
        /** If `null`, the scope is open by default. */
        readonly open: Tag | null,
        readonly close: Tag,
    ) {}

    toString(): string {
        return `[${this.open}, ${this.close}]`
    }

    static newInstancePool(lang: Syntax, pool: BoundariesPool): Boundaries[] {
        const boundaryMarkers: Boundaries[] = []
        for (const entry of pool) {
            if (typeof entry === 'string') {
                let tag: Tag
                try {
                    tag = lang.tagForKind(entry)!
                } catch (e) {
                    log.error(`Language does not contain token '${entry}'`)
                    throw e
                }
                boundaryMarkers.push(new this(null, tag)) // open by default
            } else {
                const [open, close] = entry
                boundaryMarkers.push(
                    new this(lang.tagForKind(open) ?? null, lang.tagForKind(close)!),
                )
            }
        }
        return boundaryMarkers
    }
}

/** Assumes automatic semicolon insertion (ASI) has already been processed. */
export type ScopeInfoConfig<ScopeKind extends string> = {
    /** @see {@link ScopeInfo.boundariesPool} */
    readonly boundaries: BoundariesPool

    /** @see {@link ScopeInfo.terminatorPool} */
    readonly terminators?: readonly UnknownTokenKind[]

    /** @see {@link ScopeInfo.flatten} */
    readonly flatten?: ScopeKind[]

    /** @see {@link ScopeInfo.once} */
    readonly once?: boolean

    /** @see {@link ScopeInfo.opaque} */
    readonly opaque?: boolean

    /** @see {@link ScopeInfo.predicates} */
    readonly require: ScopePredicate[]
}

/**
 * Contains specification details for a given scope.
 *
 * The type of each value in a {@link ScopeRegistry}.
 *
 * @see {@link ScopeStream}
 */
export class ScopeInfo<ScopeKind extends string> {
    private constructor(
        /** The scope ID. */
        readonly kind: ScopeKind,

        /**
         * The tags of the tokens that can be matched to open and close a scope, respectively.
         *
         * Each open-close pairing is represented as a `Boundaries` instance.
         * If `open` is `null` for any element, the scope does not require an opening
         * token to become open. Instead, it becomes open by default.
         */
        readonly boundariesPool: readonly Boundaries[],

        /**
         * The tags of the tokens that can be matched to unconditionally close a scope,
         * including if it has not been opened yet.
         *
         * If the scope was never opened, the region the scope covers begins after the scope marker.
         */
        readonly terminatorPool: readonly Tag[],

        /**
         * If true, while this scope is not closed, closing any subsequent scope also closes
         * this one, and so on for other scopes where `flatten` is true.
         * Additionally, opening any subsequent scope also opens
         * this one, and so on for other scopes where `flatten` is true.
         */
        readonly flatten: readonly ScopeKind[] | null,

        /**
         * If true, a scope dependency (e.g. `eitherOpen`, `eitherPrimed`, `eitherParent` predicates)
         * can only be used to recognize this scope once for a given instance of that scope.
         */
        readonly once: boolean,

        /** If true, no other scopes are recognized while this scope is open. */
        readonly opaque: boolean,

        /** Closing token kinds, cached for easy access if open by default. */
        readonly closeKinds: readonly Tag[] | null,

        /**
         * Guards whether the scope can be recognized,
         * even if all other constraints are satisfied.
         */
        readonly predicates: ScopePredicate[],
    ) {}

    get isOpenByDefault(): boolean {
        return this.closeKinds !== null
    }

    toString(): string {
        return `ScopeInfo(${this.kind})`
    }

    static newInstance<ScopeKind extends string>(
        lang: Syntax,
        scopeKind: ScopeKind,
        cfg: ScopeInfoConfig<ScopeKind>,
    ): ScopeInfo<ScopeKind> {
        const boundaries = Boundaries.newInstancePool(lang, cfg.boundaries)
        const isOpenByDefault = boundaries.some(e => e.open === null)
        return new this(
            scopeKind,
            boundaries,
            cfg.terminators?.map(e => lang.tagForKind(e)!) ?? [],
            cfg.flatten ?? null,
            cfg.once ?? false,
            cfg.opaque ?? false,
            isOpenByDefault ? boundaries.map(e => e.close) : null,
            cfg.require,
        )
    }
}

/**
 * Configuration parameter for {@link ScopeRegistry}.
 * @see {@link ScopeRegistry.newInstance}
 */
export type ScopeRegistryConfig<ScopeKind extends string> = {
    readonly [K in ScopeKind]: ScopeInfoConfig<ScopeKind>
}

/**
 * Top-level data structure mapping every unique scope for a given language
 * to its details.
 *
 * @see {@link ScopeRegistry.newInstance}
 * @see {@link extractScopes}
 */
export class ScopeRegistry<ScopeKind extends string> {
    private _entries: ScopeInfo<ScopeKind>[] | null = null
    private readonly entriesByMarker = new Map<UnknownTokenKind, ScopeInfo<ScopeKind>[]>()

    private constructor(
        private readonly langCallback: () => Syntax,
        private readonly cfg: ScopeRegistryConfig<ScopeKind>,
    ) {}

    /**
     * The corresponding `Language` is passed as a callback to circumvent JavaScript module loading
     * order issues.
     *
     * Scopes are evaluated in the order they are declared, and only the first match is used.
     * To keep the order from mattering, no two scopes should match the same token.
     *
     * # Type Parameter
     *
     * Callers should always infer `Config`.
     *
     * Extraction of the congifuration object type to a type parameter enables automatic extraction of
     * the key string union type. This allows callers to define a scope registry without first
     * defining a string union of the keys (`ScopeKind` variants).
     */
    static newInstance<Config extends ScopeRegistryConfig<string>>(
        langCallback: () => Syntax,
        cfg: Config,
    ): ScopeRegistry<keyof Config & string> {
        return new this(langCallback, cfg)
    }

    get entries(): readonly ScopeInfo<ScopeKind>[] {
        if (!this._entries) {
            this._entries = []
            const lang = this.langCallback()
            for (const [key, val] of entries(this.cfg)) {
                this._entries.push(ScopeInfo.newInstance(lang, key, val))
            }
        }
        return this._entries
    }

    /**
     * Returns all valid scopes found in the token stream.
     *
     * `begin` may be the head of a token stream. If it is not, that token is the first one
     * checked for a match to a scope marker.
     */
    extractScopes(tokens: readonly Token[]): IntervalTree<Scope<ScopeKind>> {
        const stream = ScopeStream.newInstance<ScopeKind>(tokens, this.langCallback())
        while (!stream.isExhausted()) {
            // Close finished scopes first, so that a scope beginning at the same token
            // (e.g. `closure` after `closureParams`) is not nested inside them and discarded
            const used = stream.closeFinished()
            if (!stream.isOpaque) {
                for (const query of this.entriesAt(stream.cur()!.kind)) {
                    if (stream.parse(query)) {
                        break
                    }
                }
            }
            if (used) {
                stream.adv()
            } else {
                stream.collect()
            }
        }
        stream.finish()
        return stream.closed
    }

    /** Returns every scope that may begin at the given kind of token. */
    private entriesAt(kind: UnknownTokenKind): readonly ScopeInfo<ScopeKind>[] {
        let pool = this.entriesByMarker.get(kind)
        if (!pool) {
            pool = this.entries.filter(e =>
                e.predicates.every(p => p.markers?.includes(kind) ?? true),
            )
            this.entriesByMarker.set(kind, pool)
        }
        return pool
    }
}

// =============================================================================================
// Scope Analysis
// =============================================================================================

/**
 * Brackets that count towards nesting depth.
 *
 * Angle brackets are excluded, as they may also be comparison operators.
 */
const NESTING_KINDS: KindSet = new Set([...PARENS, ...BRACS, ...CURLIES])

/** A scope in the `unclosed` stack of {@link ScopeStream} */
export class UnclosedScope<ScopeKind extends string> {
    private _expectedClose: readonly Tag[] | null = null
    private _isOpen: boolean = false
    private _isReopened: boolean = false
    private _deactivated: ScopeKind[] = []

    private constructor(
        readonly query: ScopeInfo<ScopeKind>,
        readonly markerPos: number,
        readonly markerIdx: number,
        private _begin: number,
        private _depth: number,
    ) {}

    static newInstance<ScopeKind extends string>(
        query: ScopeInfo<ScopeKind>,
        marker: Token,
        markerIdx: number,
        depth: number,
    ): UnclosedScope<ScopeKind> {
        const self = new this(query, marker.begin, markerIdx, marker.end, depth)
        if (query.isOpenByDefault) {
            self.open(marker.end, query.closeKinds!, depth)
        }
        return self
    }

    /**
     * How many brackets enclose the contents of this scope.
     *
     * Tokens nested any deeper cannot open or close it.
     */
    get depth(): number {
        return this._depth
    }

    get begin(): number {
        return this._begin
    }

    get expectedClose(): readonly Tag[] | null {
        return this._expectedClose
    }

    get isOpen(): boolean {
        return this._isOpen
    }

    get isReopened(): boolean {
        return this._isReopened
    }

    get deactivated(): readonly ScopeKind[] {
        return this._deactivated
    }

    /** Returns `true` if this scope is open and the given token is the only one that can close it. */
    isOnlyClosedBy(tag: Tag): boolean {
        return this.isOpen && (this.expectedClose?.every(e => e === tag) ?? false)
    }

    toString(): string {
        return `${this.query.kind}(${this.isOpen ? '🟢' : '🔴'})`
    }

    deactivate(innerScope: ScopeKind) {
        this._deactivated.push(innerScope)
    }

    /** Can be called a second time to declare a scope to be open at a later token. */
    open(begin: number, expectedClose: readonly Tag[], depth: number) {
        if (this._isOpen) {
            this._isReopened = true
        }
        this._begin = begin
        this._expectedClose = expectedClose
        this._depth = depth
        this._isOpen = true
    }

    close(end: number): Scope<ScopeKind> {
        return Scope.newInstance(this.query.kind, this.markerPos, this.markerIdx, this.begin, end)
    }
}

/**
 * A cursor over a token stream to extract scope information.
 *
 * Unlike a `Tape`, the position always starts at 0 and can only be incremented.
 *
 * Tokens may be visited in multiple parts, so that each part can open or close its own scope.
 * The position does not change between parts.
 *
 * @see {@link Syntax.split}
 */
export class ScopeStream<ScopeKind extends string> {
    readonly closed: IntervalTree<Scope<ScopeKind>>
    private _idx = 0

    /** The parts of the current token, or only the token itself if it is not split. */
    private parts: readonly Token[]
    private partIdx = 0

    /** All unclosed brackets before the current token. */
    private readonly brackets: Token[] = []

    private _depth = 0

    /** Whether the current token closes one of the unclosed brackets. */
    private isBracketEnd = false
    private readonly deactivationQueue: UnclosedScope<ScopeKind>[] = []

    /** Permitted to be mutable when passed to predicates. */
    readonly unclosed: UnclosedScope<ScopeKind>[]

    private constructor(
        readonly tokens: readonly Token[],
        private readonly lang: Syntax,
    ) {
        this.closed = IntervalTreeService.newInstance<Scope<ScopeKind>>()
        this.unclosed = []
        this.parts = this.split()
        this.trace('Logging ready (🔴 = unopened, 🟢 = opened)')
    }

    static newInstance<ScopeKind extends string>(
        tokens: readonly Token[],
        lang: Syntax,
    ): ScopeStream<ScopeKind> {
        return new this<ScopeKind>(tokens, lang)
    }

    toString(): string {
        const closed = this.closed.items.map(e => e.value)
        return `[${this.cur()}]: [${this.unclosed}] -> [${closed}]`
    }

    get idx(): number {
        return this._idx
    }

    /** How many brackets enclose the current token. Brackets enclose their own closer. */
    get depth(): number {
        return this._depth
    }

    /** Whether the nearest scope is open and prevents others from being recognized. */
    get isOpaque(): boolean {
        const top = this.unclosed.at(-1)
        return top !== undefined && top.isOpen && top.query.opaque
    }

    constrainOnce(target: UnclosedScope<ScopeKind> | undefined) {
        if (!target) {
            return
        }
        this.deactivationQueue.push(target)
    }

    /** The token, or part of a token, currently being pointed to. */
    cur(): Token | undefined {
        return this.parts[this.partIdx]
    }

    /** Advances to the next part of the current token, or to the next token if there are none. */
    adv() {
        this.partIdx += 1
        if (this.partIdx < this.parts.length) {
            return
        }
        const tok = this.tokens[this._idx]
        if (this.isBracketEnd) {
            this.brackets.length = this.depth - 1 // discards unfinished brackets inside
        } else if (tok.isOpenBracket() && NESTING_KINDS.has(tok.kind)) {
            this.brackets.push(tok)
        }
        this._idx += 1
        this.partIdx = 0
        this.parts = this.split()
        this.updateDepth()
    }

    /** Updates `depth` and `isBracketEnd` for the current token. */
    private updateDepth() {
        this._depth = this.brackets.length
        this.isBracketEnd = false
        const tok = this.tokens[this._idx]
        if (!tok?.isCloseBracket() || !NESTING_KINDS.has(tok.kind)) {
            return
        }
        for (let idx = this.brackets.length - 1; idx >= 0; --idx) {
            const open = this.brackets[idx]
            if (open.bracketHash === ~tok.bracketHash) {
                this._depth = idx + 1
                this.isBracketEnd = true
                return
            }
            if (open.kind === 'OPEN_CURLY') {
                return // a stray `)` or `]` cannot end a block
            }
        }
    }

    /** Returns how many brackets enclose the contents of a scope beginning at the current token. */
    private innerDepth(): number {
        const tok = this.cur()!
        return tok.isOpenBracket() && NESTING_KINDS.has(tok.kind) ? this.depth + 1 : this.depth
    }

    /**
     * Returns the parts of the current token.
     *
     * The token is only split if, for every close bracket it contains,
     * there is a scope at the top of the stack waiting for it.
     * Otherwise (e.g. `a >> b`), the only part is the token itself. This is also the case if it would
     * only change kind, so that scopes can tell `::<` apart from `<`.
     */
    private split(): Token[] {
        if (this.isExhausted()) {
            return []
        }
        const tok = this.tokens[this._idx]
        const parts = this.lang.split(tok)
        if (!parts || parts.length === 1) {
            return [tok]
        }
        const canSplit = parts
            .filter(e => e.isCloseBracket())
            .every((e, idx) => this.unclosed.at(-1 - idx)?.isOnlyClosedBy(e.tag))
        return canSplit ? parts : [tok]
    }

    /** Returns true if the current token is the tail. */
    isExhausted(): boolean {
        return this._idx >= this.tokens.length
    }

    /**
     * Logs the trace message, interpolating shorthands as needed whenever `LogLevel === Trace`.
     * Provides the caller and current position in every message.
     *
     * **Shorthands**
     *
     * - `$()`: Next positional format argument
     * - `$(unclosed)`: Unclosed scope stack
     * - `$(closed)`: Closed scopes
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    private trace(msg: string, ...fmt: any[]) {
        if (log.logLevel !== LogLevel.Trace) {
            return
        }
        fmt = fmt.map(e => e.toString())
        msg = msg.replace('$(unclosed)', `${beautify(this.unclosed.map(e => e.toString()))}`)
        msg = msg.replace(
            '$(closed)',
            `${beautify(this.closed.items.map(e => e.value.toString()))}`,
        )
        for (let idx = 0; idx < fmt.length; ++idx) {
            msg = msg.replace('$()', fmt[idx].toString())
        }
        const caller = `${getCallerName().replace('ScopeStream.', '')}:`.padEnd(10)
        msg = msg.trimEnd() // `beautify` can append extra newline
        log.trace(`ScopeStream(${this._idx}).${caller} ${msg}`)
    }

    /**
     * Parses the next scope signature (marker + attributes + sentinel) up to,
     * and including, the terminator (typically an open bracket).
     *
     * If the signature was matched, it is primed to be added to the underlying scope map.
     * Scopes that are flattened share the opener-closer pair of the next scope.
     * As a result, they are primed and closed at the same time.
     * Multiple scopes can be flattened to the same opener-closer pair.
     *
     * If the match was successful, consumes the current token.
     *
     * @returns `true` if the scope signature was matched.
     */
    parse(info: ScopeInfo<ScopeKind>): boolean {
        const { predicates, kind } = info
        if (this.isExhausted()) {
            this.trace('[$()] Fail (stream is exhausted)', kind)
            return false
        }
        const cur = this.cur()!
        if (this.deactivationQueue.length !== 0) {
            // Discard targets of previous signatures
            // Always clearing the queue is measurably slower, even if empty
            this.deactivationQueue.length = 0
        }
        for (const [idx, pred] of predicates.entries()) {
            if (!pred(this.tokens, this.idx, this, info)) {
                this.trace('[$()] Fail (predicate $() failed)', kind, idx)
                return false
            }
        }
        const scope = UnclosedScope.newInstance(info, cur, this.idx, this.innerDepth())
        this.unclosed.push(scope)
        if (log.logLevel === LogLevel.Trace) {
            // check once in production
            this.trace('[$()] All predicates passed. Push to stack', kind)
            this.trace('unclosed = $(unclosed)')
        }
        if (info.once) {
            for (const target of this.deactivationQueue) {
                target.deactivate(kind)
                this.trace('[$()] Deactivated for $()', kind, target)
            }
        }
        return true
    }

    /** Closes all opened scopes and discards all primed scopes. */
    finish() {
        if (this._idx - 1 >= this.tokens.length) {
            this.trace('Fail (stream is exhausted)')
            return
        }
        if (this._idx === 0) {
            this.trace('Skip (no tokens consumed)')
            return
        }
        const end = this.tokens[this._idx - 1].end
        for (const scope of this.unclosed) {
            if (scope.isOpen) {
                this.trace('Close $()', scope)
                const s = scope.close(end)
                this.closed.insert(s.interval, s)
            }
        }
        this.unclosed.length = 0
        if (log.logLevel === LogLevel.Trace) {
            // check once in production
            this.trace('unclosed = $(unclosed)')
            this.trace('closed = $(closed)')
        }
    }

    /**
     * Closes every open scope at the top of the stack that ends at the current token.
     *
     * This function should be called at the start of every iteration
     * of the scope extraction loop. Does not advance the token stream.
     *
     * @returns `true` if the token belonged to the last scope closed,
     * and so must not open or close any other scope on the stack.
     */
    closeFinished(): boolean {
        const tok = this.cur()
        if (!tok) {
            return false
        }
        let top = this.unclosed.at(-1)
        while (top?.isOpen && this.depth <= top.depth && top.expectedClose?.includes(tok.tag)) {
            this.closeAt(this.unclosed.length - 1, tok.begin)
            if (this.isOwnBracket(top, tok)) {
                return true
            }
            top = this.unclosed.at(-1)
        }
        return false
    }

    /**
     * Opens or closes the topmost scope (as well as any flattened scopes)
     * depending on the current token.
     *
     * This function should be called at the end of every iteration
     * of the scope extraction loop, unless the token was used up by {@link closeFinished}.
     *
     * Unexpected openers or closers belonging to any incomplete scope that is
     * not the top scope should close/open that scope and discard all that are above.
     *
     * Advances the token stream before returning.
     */
    collect() {
        let pass = 1
        do {
            this.trace('Pass $()', pass)
            pass += 1
        } while (this._collect())
        this.adv()
        if (log.logLevel === LogLevel.Trace) {
            // check once in production
            this.trace('Completed $() passes', pass - 1)
            this.trace('unclosed = $(unclosed)')
            this.trace('closed = $(closed)')
        }
    }

    /**
     * Closes the scope at the given index of `unclosed`, along with any scopes flattened to it.
     * All incomplete scopes above it are discarded.
     */
    private closeAt(idx: number, end: number) {
        const { unclosed, closed } = this
        unclosed.length = idx + 1
        const s = unclosed.pop()!.close(end)
        closed.insert(s.interval, s)
        while (unclosed.at(-1)?.query.flatten?.includes(s.kind)) {
            // cascade changes to adjacent flat scopes
            const fs = unclosed.pop()!.close(end)
            closed.insert(fs.interval, fs)
        }
    }

    /**
     * Returns `true` if the token is a close bracket, and the only token that can close this scope.
     *
     * Such a token belongs to this scope alone, so it must not close any enclosing scope.
     * Otherwise (e.g. `typeAnno` before `}`), the token only delimits this scope,
     * and may still close the one enclosing it.
     */
    private isOwnBracket(scope: UnclosedScope<ScopeKind>, tok: Token): boolean {
        return tok.isCloseBracket() && scope.isOnlyClosedBy(tok.tag)
    }

    /** Returns `true` if the current token may still open or close another scope. */
    private _collect(): boolean {
        if (this.isExhausted()) {
            this.trace('Fail (stream is exhausted)')
            return false
        }
        const tok = this.cur()!
        const { unclosed } = this
        if (unclosed.length === 0) {
            this.trace('Fail (unclosed = $(unclosed))')
            return false
        }
        const tag = tok.tag
        const top = unclosed.at(-1)!

        // Attempt to close top scope by matching to any expected closer
        // Top scope was opened by previous call
        if (top.isOpen) {
            if (this.depth > top.depth) {
                return false // nested inside top scope
            }
            if (top.expectedClose?.includes(tag)) {
                this.closeAt(unclosed.length - 1, tok.begin)
                return !this.isOwnBracket(top, tok)
            }
            if (this.isBracketEnd) {
                // Scope is unfinished, but the bracket enclosing it ends here
                this.closeAt(unclosed.length - 1, tok.begin)
                return true
            }
            return false
        }

        // Find topmost scope that can be resolved, then discard all that are above
        for (let idx = unclosed.length - 1; idx >= 0; --idx) {
            const scope = unclosed[idx]
            if (this.depth > scope.depth) {
                continue // nested inside this scope
            }
            for (const boundaries of scope.query.boundariesPool) {
                // Attempt to open scope by matching to opener
                //todo if tag is boundaries  open and inp nt scope  is open  or nt scope  is reopened  [ENTER]
                //todo highlight identifiers that may conflict ('if' prefix, 'is', 'vecof')
                if (tag === boundaries.open && (!scope.isOpen || !scope.isReopened)) {
                    const depth = this.innerDepth()
                    scope.open(tok.end, [boundaries.close], depth)
                    for (idx -= 1; idx >= 0; --idx) {
                        if (!unclosed.at(idx)?.query.flatten?.includes(scope.query.kind)) {
                            break
                        }
                        unclosed[idx].open(tok.end, [boundaries.close], depth)
                    }
                    return true
                }

                // Attempt to close scope by matching to any closer
                // Scope is always-open or always-primed
                if (tag === boundaries.close && (scope.isOpen || boundaries.open === null)) {
                    this.closeAt(idx, tok.begin)
                    return !this.isOwnBracket(scope, tok)
                }
            }
            if (!scope.isOpen && scope.query.terminatorPool.includes(tag)) {
                this.closeAt(idx, tok.begin)
                return true
            }
        }
        return false
    }
}
