//! Syntax configuration schema and utilities.
//!
//! For general utilities related to text manipulation, refer to `text_utils.ts`.
import { IdRule, IdRuleResolvable } from '@/id_rule'
import Tape from '@/tape'
import { compareBy, entries, rebindToMap, select } from '@/utils/collections'
import { Direction, escapeRegex, hashCode, Span } from '@/utils/strings'
import { Member } from '@/utils/types'

const QUOTE = /["']/

/** @see {@link Token.bracketHash} */
const ANGLE_HASH = hashCode('ANGLE') << 1

// =============================================================================================
// Tokens
// =============================================================================================

/** A unique numerical identifier. */
export type Tag = number & { __brand: 'Tag' }

/** Wraps each object with a tag, according to a counter held by this instance. */
export class Tagger {
    private count = 0

    tag<T>(value: T): Tagged<T> {
        const next = Tagged.newInstance(this.count as Tag, value)
        this.count += 1
        return next
    }
}

/** An object assigned tag. */
export class Tagged<T> {
    private constructor(
        readonly tag: Tag,
        readonly value: T,
    ) {}

    static newInstance<T>(tag: Tag, value: T): Tagged<T> {
        return new this(tag, value)
    }
}

/**
 * An identifier assigned to a token that is unique per language.
 *
 * Invalid source code is assigned a token of `UNKNOWN`.
 */
export type TokenKind = Uppercase<string> & { __brand: 'TokenName' }

/**
 * Newtype over `string` to denote that the value should be equal to a valid `TokenKind`,
 * but that this cannot be guaranteed at compile-time.
 *
 * # Implementation
 *
 * Support for propogating {@link TokenKind} types was considered.
 * However, after much experimentation, it was deemed too complex to implement
 * without creating many foot-guns with the type system.
 *
 * This type is not branded so users do not need to perform a cast just
 * to provide these values to a configuration object
 */
export type UnknownTokenKind = Uppercase<string>

/** A set of token kinds, used to group those that are treated the same way. */
export type KindSet = ReadonlySet<UnknownTokenKind>

/**
 * A token, implemented as a node in a linked list (token stream).
 *
 * Tokens matching an empty query will not be emitted.
 * Token streams always contain at least two elements: the head and tail.
 * Only these tokens are allowed to be zero-length.
 *
 * Illegal tokens are assigned a kind of `UNKNOWN` and a tag of -1.
 */
export class Token extends Span {
    private constructor(
        begin: number,
        end: number,
        readonly tag: Tag,
        readonly kind: TokenKind,

        /**
         * A unique hash to discern whether this token is a bracket.
         * If it is not, this is set to 0.
         *
         * The LSB is 0 for open brackets and 1 for close brackets.
         *
         * To derive the open or close form if this token is a bracket, apply a bitwise NOT. */
        readonly bracketHash: number,
    ) {
        super(begin, end)
    }

    get isUnknown(): boolean {
        return this.tag === Token.UNKNOWN_TAG
    }

    toString(): string {
        return `${this.kind}${super.toString()}`
    }

    /** Bracket hashes by token kind, cached to reduce overhead during tokenization. */
    private static readonly bracketHashes = new Map<TokenKind, number>()

    static readonly UNKNOWN_KIND: TokenKind = 'UNKNOWN' as TokenKind
    static readonly UNKNOWN_TAG = -1 as Tag

    /**
     * Searches the array linearly starting at the given index
     * for the matching close bracket.
     *
     * Returns the index of the token, or -1 if none is found or this is not an open bracket.
     */
    findCloseBracket(tokens: readonly Token[], startIdx: number = 0): number {
        if (!this.isOpenBracket()) {
            return -1
        }
        return this.findMatch(tokens, startIdx, 1)
    }

    /**
     * Searches the array linearly backwards starting at the given index
     * for the matching open bracket.
     *
     * Returns the index of the token, or -1 if none is found or this is not a close bracket.
     */
    findOpenBracket(tokens: readonly Token[], startIdx: number = tokens.length - 1): number {
        if (!this.isCloseBracket()) {
            return -1
        }
        return this.findMatch(tokens, startIdx, -1)
    }

    /**
     * Angle brackets are ignored, since they may be comparisons: `(a < b)`.
     *
     * @see {@link Syntax.findAngleBracket}
     *
     * Stops at any bracket that is closed without being opened, or the reverse if going backwards.
     */
    private findMatch(tokens: readonly Token[], startIdx: number, step: 1 | -1): number {
        let depth = 0
        for (let idx = startIdx; idx >= 0 && idx < tokens.length; idx += step) {
            const tok = tokens[idx]
            if (!tok.isBracket() || tok.isAngleBracket()) {
                continue
            }
            if (tok.isOpenBracket() === this.isOpenBracket()) {
                depth += 1
            } else if (depth !== 0) {
                depth -= 1
            } else {
                return tok.bracketHash === ~this.bracketHash ? idx : -1
            }
        }
        return -1
    }

    static newInstance(begin: number, length: number, tag: Tag, kind: TokenKind): Token {
        let bracketHash = this.bracketHashes.get(kind)
        if (bracketHash === undefined) {
            if (kind.startsWith('OPEN_')) {
                bracketHash = hashCode(kind.slice('OPEN_'.length)) << 1
            } else if (kind.startsWith('CLOSE_')) {
                bracketHash = ~(hashCode(kind.slice('CLOSE_'.length)) << 1)
            } else {
                bracketHash = 0
            }
            this.bracketHashes.set(kind, bracketHash)
        }
        return new this(begin, begin + length, tag, kind, bracketHash)
    }

    static unknown(begin: number, length: number): Token {
        return new this(begin, begin + length, Token.UNKNOWN_TAG, Token.UNKNOWN_KIND, 0)
    }

    /**
     * Returns true if the token is editable per character.
     *
     * Aside from `ID` and comments, this includes any kind ending in '_ID'.
     *
     * This attribute is purposely left uncached to reduce overhead during tokenization.
     */
    static isEditable(kind: TokenKind): boolean {
        return kind === 'ID' || kind.endsWith('_ID') || kind.endsWith('COMMENT')
    }

    /**
     * Returns the index of the closest token for a given cursor offset
     * and in the given direction, resolving whitespace gaps.
     *
     * If one is not found, returns -1.
     *
     * @param tokens Flat array of tokens, strictly sorted by token.begin.
     * @param offset The active numeric cursor position.
     * @param bias Directional preference when cursor sits in a whitespace gap or between tokens.
     */
    static findNearest(tokens: readonly Token[], offset: number, bias: Direction): number {
        if (tokens.length === 0) {
            return -1
        }
        let lowIdx = 0
        let highIdx = tokens.length - 1

        // 1. Biased binary search to find exact overlap or the tightest containing bounds
        while (lowIdx <= highIdx) {
            const midIdx = (lowIdx + highIdx) >> 1 // fast floor division
            const tok = tokens[midIdx]
            if (offset >= tok.begin && offset <= tok.end) {
                if (
                    offset === tok.end &&
                    midIdx < tokens.length - 1 &&
                    tokens[midIdx + 1].begin === offset
                ) {
                    return bias === 'left' ? midIdx : midIdx + 1
                }
                if (offset === tok.begin && midIdx > 0 && tokens[midIdx - 1].end === offset) {
                    return bias === 'left' ? midIdx - 1 : midIdx
                }
                return midIdx // internal hit
            }
            if (offset < tok.begin) {
                highIdx = midIdx - 1
            } else {
                lowIdx = midIdx + 1
            }
        }

        // 2. Fallback: The cursor is in a whitespace gap between two tokens.
        // At this point, `highIdx` points to the token immediately before the gap,
        // and `lowIdx` points to the token immediately after the gap.
        if (highIdx < 0) {
            return 0
        }
        if (lowIdx >= tokens.length) {
            return tokens.length - 1
        }
        return bias === 'left' ? highIdx : lowIdx
    }

    /** Returns the index of the first token beginning at or after the given offset. */
    static indexFrom(tokens: readonly Token[], offset: number): number {
        let lowIdx = 0
        let highIdx = tokens.length
        while (lowIdx < highIdx) {
            const midIdx = (lowIdx + highIdx) >> 1 // fast floor division
            if (tokens[midIdx].begin < offset) {
                lowIdx = midIdx + 1
            } else {
                highIdx = midIdx
            }
        }
        return lowIdx
    }

    isBracket(): boolean {
        return this.bracketHash !== 0
    }

    isOpenBracket(): boolean {
        return this.isBracket() && (this.bracketHash & 1) === 0
    }

    isCloseBracket(): boolean {
        return this.isBracket() && (this.bracketHash & 1) === 1
    }

    /** Returns true if this is `<` or `>`, which may be a comparison, unlike other brackets. */
    isAngleBracket(): boolean {
        return this.bracketHash === ANGLE_HASH || this.bracketHash === ~ANGLE_HASH
    }

    /** Returns true if this is a string or character literal. */
    isQuoted(): boolean {
        return this.kind.endsWith('STRING') || this.kind.endsWith('CHAR')
    }

    /**
     * Returns true if this is a string or character literal, and the range is between its quotes.
     *
     * Anything before the opening quote or after the closing one counts as part of that quote,
     * since literals such as `r#"a"#` break without it.
     */
    isBetweenQuotes(text: string, begin: number, end: number): boolean {
        if (!this.isQuoted()) {
            return false
        }
        const literal = text.slice(this.begin, this.end)
        const openIdx = literal.search(QUOTE)
        const closeIdx = literal.lastIndexOf(literal[openIdx])
        return begin > this.begin + openIdx && end <= this.begin + closeIdx
    }
}

// =============================================================================================
// Language (Lexer) Description
// =============================================================================================

/**
 * Parses tokens manually as a last resort when strings and regexes will not suffice.
 *
 * Returns the matching substring, or an empty string if resolution fails.
 *
 * Resolvers should not store state between calls, since tokenization may begin mid-file.
 * If context is needed, derive it from `tokens`, which contains every token before the tape position.
 */
export type TokenResolver = (tape: Tape, tokens: readonly Token[]) => string

/**
 * Configuration parameter for {@link Syntax}.
 * @see {@link Syntax.newInstance}
 */
export type LanguageConfig = {
    /** Each item supplied becomes a string or pattern token in this language. */
    readonly declare: Record<string, string | RegExp | TokenResolver>

    /**
     * Each item supplied becomes a {@link Syntax} instance,
     * then inherits all tokens from that instance.
     *
     * # Implementation
     *
     * Care must be taken not to inherit from language presets before they are initialized.
     */
    readonly inherit?: LanguageResolvable[]

    /** @see {@link Syntax.keywords} */
    readonly keywords?: readonly string[]

    /** @see {@link Syntax.ignore} */
    readonly $ignore?: RegExp

    /** @see {@link Syntax.idRule} */
    readonly $idRule?: IdRuleResolvable

    /** @see {@link Syntax.splits} */
    readonly $split?: SplitConfig
}

/**
 * Maps token kinds to the kinds of the string tokens they consist of, in order.
 *
 * If there is only one, the whole token may be read as that kind, such as `::<` as `<`.
 */
export type SplitConfig = Readonly<Record<UnknownTokenKind, readonly UnknownTokenKind[]>>

/** Any input to {@link Syntax.resolve}. */
export type LanguageResolvable = Syntax | Member<typeof LanguagePreset>

/** Specifies a vocabulary of tokens that can be used to tokenize a source file. */
export class Syntax {
    private readonly tagsForKinds: Map<TokenKind, Tag>
    private readonly kindsForTags: Map<Tag, TokenKind>

    // only the entries that can match are tested, since most tokens match none of them
    private readonly keywordsByFirst: Map<string, [TokenKind, Tagged<string>][]>
    private readonly stringsByFirst: Map<string, [TokenKind, Tagged<string>][]>

    private constructor(
        /**
         * Tokens matching an exact keywordose token names.
         * This are tested such that they must be a whole word.
         */
        private readonly keywords: Map<TokenKind, Tagged<string>>,

        /** Tokens matching exact strings. */
        private readonly strings: Map<TokenKind, Tagged<string>>,

        /** Tokens matching regular expressions. */
        private readonly patterns: Map<TokenKind, Tagged<RegExp>>,

        /**
         * Tokens matched by manipulating a tape.
         *
         * After executing the resolver, the position of the tape is restored.
         */
        private readonly resolvers: Map<TokenKind, Tagged<TokenResolver>>,

        /**
         * If a pattern is assigned to the property `$ignore` determines which characters are ignored
         * before the first token and after each subsequent token (e.g., whitespace).
         */
        readonly ignore: RegExp | null,

        /**
         * Used to determine boundaries between keywords and other tokens.
         *
         * Defaults to `IdentifierBounds.EXACT`.
         */
        readonly idRule: IdRule,

        /**
         * Tokens that may also be read as multiple smaller tokens during scope analysis,
         * such as `>>` when it closes two nested generics.
         *
         * This does not affect tokenization.
         *
         * @see {@link split}
         */
        private readonly splits: ReadonlyMap<UnknownTokenKind, readonly UnknownTokenKind[]>,
    ) {
        this.tagsForKinds = new Map<TokenKind, Tag>([
            ...[...keywords].map(([kind, kword]) => [kind, kword.tag] as const),
            ...[...strings].map(([kind, text]) => [kind, text.tag] as const),
            ...[...patterns].map(([kind, pattern]) => [kind, pattern.tag] as const),
            ...[...resolvers].map(([kind, resolver]) => [kind, resolver.tag] as const),
            [Token.UNKNOWN_KIND, Token.UNKNOWN_TAG],
        ])

        this.kindsForTags = new Map<Tag, TokenKind>([
            ...[...this.tagsForKinds].map(([kind, tag]) => [tag, kind] as const),
            [Token.UNKNOWN_TAG, Token.UNKNOWN_KIND],
        ])
        this.keywordsByFirst = groupByFirst(keywords)
        this.stringsByFirst = groupByFirst(strings)
    }

    tagForKind(kind: UnknownTokenKind): Tag | undefined {
        return this.tagsForKinds.get(kind as TokenKind)
    }

    kindForTag(tag: Tag): TokenKind | undefined {
        return this.kindsForTags.get(tag)
    }

    /** Returns the sub-language from the tokens whose kinds match the pattern. */
    select(pattern: string | RegExp): Syntax {
        if (typeof pattern === 'string') {
            pattern = new RegExp(escapeRegex(pattern))
        }
        return new Syntax(
            select(this.keywords, k => pattern.test(k)),
            select(this.strings, k => pattern.test(k)),
            select(this.patterns, k => pattern.test(k)),
            select(this.resolvers, k => pattern.test(k)),
            this.ignore,
            this.idRule,
            this.splits,
        )
    }

    /** Returns the smaller tokens this token consists of, or `undefined` if it cannot be split. */
    split(tok: Token): Token[] | undefined {
        const kinds = this.splits.get(tok.kind)
        if (!kinds) {
            return undefined
        }
        let begin = tok.begin
        return kinds.map(e => {
            const kind = e as TokenKind
            const { tag, value } = this.strings.get(kind)!
            const length = kinds.length === 1 ? tok.length : value.length
            const part = Token.newInstance(begin, length, tag, kind)
            begin = part.end
            return part
        })
    }

    /**
     * Returns the angle bracket that closes or opens the given one, or `undefined` if there is none,
     * such as for a comparison.
     *
     * The result may only be a part of a token, such as one half of `>>`.
     *
     * Since only operators have a space on both sides, `<` is ignored if it does. This is not needed
     * for `>`, since any type arguments before a comparison are already closed.
     *
     * Anything in other brackets is skipped, and the search ends where those around it do.
     *
     * @param bracket The bracket to match, if it is only a part of the token, as given by {@link split}.
     * @see {@link Token.findCloseBracket} for any other kind of bracket
     */
    findAngleBracket(
        tokens: readonly Token[],
        bracketIdx: number,
        bracket: Token = tokens[bracketIdx],
    ): Token | undefined {
        const isOpen = bracket.isOpenBracket()
        if (isOpen && isSpaced(bracketIdx)) {
            return undefined
        }
        const step = isOpen ? 1 : -1
        let depth = 0
        let outerDepth = 0 // of other brackets
        for (let idx = bracketIdx; idx >= 0 && idx < tokens.length; idx += step) {
            const tok = tokens[idx]
            if (tok.isBracket() && !tok.isAngleBracket()) {
                outerDepth += tok.isOpenBracket() === isOpen ? 1 : -1
                if (outerDepth < 0) {
                    return undefined
                }
                continue
            }
            if (outerDepth !== 0) {
                continue
            }
            const parts = this.split(tok) ?? [tok]
            for (const part of isOpen ? parts : parts.reverse()) {
                if (
                    idx === bracketIdx &&
                    (isOpen ? part.begin <= bracket.begin : part.end >= bracket.end)
                ) {
                    continue // not after the bracket
                }
                if (!part.isAngleBracket() || (part.isOpenBracket() && isSpaced(idx))) {
                    continue
                }
                if (part.isOpenBracket() === isOpen) {
                    depth += 1
                } else if (depth === 0) {
                    return part
                } else {
                    depth -= 1
                }
            }
        }
        return undefined

        /** Returns true if there is whitespace on both sides of the token. */
        function isSpaced(idx: number): boolean {
            const { begin, end } = tokens[idx]
            return tokens[idx - 1]?.end < begin && tokens[idx + 1]?.begin > end
        }
    }

    /**
     * Returns a map of name-capture entries for each token.
     *
     * Keywords are not strictly language keywords, but rather tokens whose kind is the same as
     * its matching string in all uppercase. They are given precedence over ordinary string tokens.
     *
     * Evaluation order:
     * 1. Keyword
     * 2. String
     * 3. Pattern
     *
     * Precedence rules:
     * - **Keyword:** Declaration order, declared first
     * - **String:** Longer queries are matched first
     * - **Pattern:** Declaration order, declared first
     *
     * Inherited tokens can be overriden
     *
     * # Implementation
     *
     * An attempt was made to enforce vocabulary inheritance rules, but the consequences were:
     * 1. Too complex for not enough benefit
     * 2. Fragile API
     *
     * `declare` combines both string and pattern tokens to discourage clashing token names.
     */
    static newInstance(cfg: LanguageConfig): Syntax {
        const tagger = new Tagger()
        const kwords = [...(cfg.keywords ?? [])].map(e => tagger.tag(e))
        const strings: Record<TokenKind, Tagged<string>> = {}
        const patterns: Record<TokenKind, Tagged<RegExp>> = {}
        const resolvers: Record<TokenKind, Tagged<TokenResolver>> = {}
        for (const kind in cfg.declare) {
            const tokenKind = kind as TokenKind
            const matcher = cfg.declare[kind]
            if (typeof matcher === 'string') {
                strings[tokenKind] = tagger.tag(matcher)
            } else if (matcher instanceof RegExp) {
                patterns[tokenKind] = tagger.tag(matcher)
            } else {
                resolvers[tokenKind] = tagger.tag(matcher)
            }
        }
        for (const parent of cfg.inherit ?? []) {
            const lang = Syntax.resolve(parent)
            for (const [kind, text] of lang.strings.entries()) {
                if (kind in cfg.declare) {
                    // allow overrides
                    continue
                }
                strings[kind] = tagger.tag(text.value)
            }

            // For keywords and patterns, collect from parent as last step to ensure
            // locally defined tokens are parsed first.
            for (const [kind, pattern] of lang.patterns.entries()) {
                if (kind in cfg.declare) {
                    continue
                }
                patterns[kind] = tagger.tag(pattern.value)
            }
            for (const [kind, resolver] of lang.resolvers.entries()) {
                if (kind in cfg.declare) {
                    continue
                }
                resolvers[kind] = tagger.tag(resolver.value)
            }
            for (const [_, kword] of lang.keywords) {
                kwords.push(tagger.tag(kword.value))
            }
        }
        return new this(
            new Map(kwords.map(e => [e.value.toUpperCase() as TokenKind, e])),
            rebindToMap(
                strings,
                compareBy(e => -e[1].value.length), // parse longer tokens first
            ),
            rebindToMap(patterns),
            rebindToMap(resolvers),
            cfg.$ignore ?? null,
            IdRule.resolve(cfg.$idRule ?? IdRule.resolve('STRICT')),
            new Map(entries(cfg.$split ?? {})),
        )
    }

    static resolve(key: LanguageResolvable): Syntax {
        return typeof key === 'string' ? LanguagePreset[`__${key}`] : key
    }

    /**
     * Tokenizes the input, and returns the buffer.
     *
     * If `target` is a string, it is converted to a `Tape` with the `idRule` of the given language.
     */
    tokenize(target: string | Tape, buf: Token[] = []): Token[] {
        const tape = typeof target === 'string' ? Tape.over(target, 0, this.idRule) : target
        this.skip(tape)
        while (!tape.isExhausted()) {
            const begin = tape.pos
            const ch = tape.raw[begin]

            // 1. Test Keywords
            for (const [kind, kword] of this.keywordsByFirst.get(ch) ?? []) {
                const { tag, value } = kword
                if (tape.isAtIdentifier(value)) {
                    // Execute check for letter on both ends,
                    // as some keywords contain leading/trailing symbols
                    buf.push(Token.newInstance(tape.pos, value.length, tag, kind))
                    tape.pos += value.length
                    break
                }
            }
            if (tape.pos !== begin) {
                this.skip(tape)
                continue
            }

            // 2. Test Strings
            for (const [kind, text] of this.stringsByFirst.get(ch) ?? []) {
                const { tag, value } = text
                if (tape.isAt(value)) {
                    buf.push(Token.newInstance(tape.pos, value.length, tag, kind))
                    tape.pos += value.length
                    break // restart from the longest string
                }
            }
            if (tape.pos !== begin) {
                this.skip(tape)
                continue
            }

            // 3. Test Patterns
            for (const [kind, pattern] of this.patterns.entries()) {
                const { tag, value } = pattern
                value.lastIndex = tape.pos
                if (value.test(tape.raw)) {
                    const length = value.lastIndex - tape.pos
                    buf.push(Token.newInstance(tape.pos, length, tag, kind as TokenKind))
                    tape.pos += length
                    break
                }
            }
            if (tape.pos !== begin) {
                this.skip(tape)
                continue
            }

            // 4. Test Resolvers
            for (const [kind, resolver] of this.resolvers.entries()) {
                const { tag, value } = resolver
                const pos = tape.pos
                const match = value(tape, buf)
                tape.pos = pos
                if (match.length !== 0) {
                    buf.push(Token.newInstance(tape.pos, match.length, tag, kind as TokenKind))
                    tape.pos += match.length
                    break
                }
            }
            if (tape.pos !== begin) {
                this.skip(tape)
                continue
            }

            // 4. Attempt Recovery
            if (tape.isExhausted()) {
                continue
            }
            while (!tape.isExhausted() && !'\r\n'.includes(tape.raw[tape.pos])) {
                // Advance past the rest of the current line (or to EOF)
                tape.pos += 1
            }
            if (tape.pos === begin) {
                // Stuck on newline itself; skip it so we always make progress
                tape.pos += 1
            }
            buf.push(Token.unknown(begin, tape.pos - begin))
            this.skip(tape)
        }
        return buf
    }

    private skip(tape: Tape) {
        const pattern = this.ignore
        if (!pattern) {
            return
        }
        pattern.lastIndex = tape.pos
        if (pattern.test(tape.raw)) {
            tape.pos = pattern.lastIndex // advance cursor
        }
    }
}

/** Groups the entries by the first character of their text, preserving their order. */
function groupByFirst(
    pool: ReadonlyMap<TokenKind, Tagged<string>>,
): Map<string, [TokenKind, Tagged<string>][]> {
    const groups = new Map<string, [TokenKind, Tagged<string>][]>()
    for (const entry of pool) {
        const first = entry[1].value[0]
        const group = groups.get(first)
        if (group) {
            group.push(entry)
        } else {
            groups.set(first, [entry])
        }
    }
    return groups
}

/**
 * Constants must be defined as static variables in this class,
 * since declaration as plain object incurs errors due to recursive reference of `inherit`.
 *
 * Since {@link Syntax.newInstance} accesses this class before it is initialized,
 * members must inherit from instances and not member keys.
 *
 * # API
 *
 * Members should not be accessed directly,
 * but should instead be obtained from {@link Syntax.resolve}.
 */
export class LanguagePreset {
    static __BRACKETS = Syntax.newInstance({
        declare: {
            OPEN_PAREN: '(',
            CLOSE_PAREN: ')',
            OPEN_BRAC: '[',
            CLOSE_BRAC: ']',
            OPEN_CURLY: '{',
            CLOSE_CURLY: '}',
        },
    })

    /** Handles ambiguity between slash operator and comments */
    static __ARITH = Syntax.newInstance({
        declare: {
            PLUS: '+',
            MINUS: '-',
            ASTERISK: '*',
            SLASH: /\/(?![/*])/y,
        },
    })

    static __ARITH_ASSIGN = Syntax.newInstance({
        declare: {
            PLUS_ASSIGN: '+=',
            MINUS_ASSIGN: '-=',
            MULT_ASSIGN: '*=',
            DIV_ASSIGN: '/=',
        },
        inherit: [LanguagePreset.__ARITH],
    })

    static __REM_ASSIGN = Syntax.newInstance({
        declare: {
            REM: '%',
            REM_ASSIGN: '%=',
        },
    })

    static __BIT_OPS = Syntax.newInstance({
        declare: {
            AND: '&',
            OR: '|',
            XOR: '^',
            SHL: '<<',
            SHR: '>>',
        },
    })

    static __BIT_OPS_ASSIGN = Syntax.newInstance({
        declare: {
            AND_ASSIGN: '&=',
            OR_ASSIGN: '|=',
            XOR_ASSIGN: '^=',
            SHL_ASSIGN: '<<=',
            SHR_ASSIGN: '>>=',
        },
        inherit: [LanguagePreset.__BIT_OPS],
    })

    static __BOOL_LOGIC = Syntax.newInstance({
        declare: {
            AND_AND: '&&',
            OR_OR: '||',
            BANG: '!',
            OPEN_ANGLE: '<',
            CLOSE_ANGLE: '>',
            EQ_EQ: '==',
            NOT_EQ: '!=',
            LE: '<=',
            GE: '>=',
        },
    })

    static __C_COMMENTS = Syntax.newInstance({
        declare: {
            LINE_COMMENT: /\/\/.*/y,
            BLOCK_COMMENT: /\/\*[\s\S]*?\*\//y,
        },
    })

    static __C_PUNCT = Syntax.newInstance({
        declare: {
            EQUALS: '=',
            COLON: ':',
            DOT: '.',
            COMMA: ',',
            SEMICOLON: ';',
        },
    })

    static __C_ID = Syntax.newInstance({
        declare: {
            ID: /[a-zA-Z_][a-zA-Z_0-9]*/y,
        },
    })

    static __C_CHAR = Syntax.newInstance({
        declare: {
            CHAR: /'\\?.'/y,
        },
    })
}
