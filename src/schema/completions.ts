//! Completion registry schema and utilities.
//!
//! Also provides algorithms and data structures used to parse completion shorthands.
import { CodeAction, Command, MarkdownString, Position, Range, TextDocument } from 'vscode'

import DocumentInfo from '@/document_info'
import log from '@/logger'
import { Token } from '@/schema/syntax'
import Scope from '@/scope'
import Tape from '@/tape'
import { Trigger } from '@/utils/char_type'
import { md } from '@/utils/diagnostics'
import { reverse } from '@/utils/strings'
import { rangeBefore } from '@/utils/vscode'

/** Contains all completion families for a given language, grouped by trigger. */
export class CompletionRegistry<ScopeKind extends string> extends Map<
    Trigger,
    CompletionFamily<ScopeKind>[]
> {
    private constructor() {
        super()
    }

    /**
     * Initializes a completion family for each configuration,
     * then stores each in a map, grouped by trigger.
     */
    static newInstance<ScopeKind extends string>(
        ...families: CompletionFamilyConfig<ScopeKind>[]
    ): CompletionRegistry<ScopeKind> {
        const self = new this<ScopeKind>()
        self.set('', []) // tested first, since any other match would prevent them from being applied
        for (const cfg of families) {
            const family = CompletionFamily.newInstance(cfg)
            if (!self.has(family.trigger)) {
                self.set(family.trigger, [family])
            } else {
                self.get(family.trigger)!.push(family)
            }
        }
        return self
    }
}

export function substitute<ScopeKind extends string>(
    target: string,
    replacement: string,
): CompletionFamilyConfig<ScopeKind> {
    const length = target.length
    return {
        docs: md`
        Expands the text.
        
        \`${target}\` → \`${replacement}\`
        `,
        trigger: '',
        minLookbehind: length,
        resolver(ctx): Completion | undefined {
            const tape = ctx.left().reversed()
            if (!tape.isAt(reverse(target))) {
                return undefined
            }
            return Completion.newInstance({
                preview: md`Insert \`${replacement}\`.`,
                target: rangeBefore(ctx.cursor, length),
                snippet: replacement.replaceAll('$', '\\$'),
            })
        },
    }
}

/**
 * Attempts to resolve a {@link Completion} using the local {@link CompletionContext context}.
 *
 * @see {@link CompletionFamily.resolver}
 */
export type CompletionResolver<ScopeKind extends string> = (
    ctx: CompletionContext<ScopeKind>,
) => Completion | undefined

/**
 * Configuration parameter for {@link CompletionFamily}.
 * @see {@link CompletionFamily.newInstance}
 */
export type CompletionFamilyConfig<ScopeKind extends string> = {
    /** @see {@link CompletionFamily.docs} */
    readonly docs: MarkdownString

    /** @see {@link CompletionFamily.minLookbehind} */
    readonly minLookbehind: number

    /** @see {@link CompletionFamily.resolver} */
    readonly resolver: CompletionResolver<ScopeKind>

    /** @see {@link CompletionFamily.trigger} */
    readonly trigger: Trigger
}

/**
 * A shorthand for a programming language element.
 *
 * Once a shorthand is detected, the user must key in a trigger (space, by default) to replace the
 * shorthand with its completion.
 *
 * Unlike chords or motions, shorthands always recognize a trigger. If the user has configured
 * the trigger to be an empty string, the default is used. This is due to the large vocabulary
 * of language-level shorthands, which makes collisions almost guaranteed.
 */
export class CompletionFamily<ScopeKind extends string> {
    private constructor(
        /**
         * A short description in Markdown, generated dynamically
         * to explain to user exactly what the shorthand does when triggered.
         * This documentation appears next to the cursor shortly after the
         * shorthand is detected but before it is triggered.
         */
        readonly docs: MarkdownString,

        /**
         * The minimum number of previous, consecutive character insertions
         * for a match to this shorthand to be valid. This is an optimization,
         * often the minimum number of characters for the base case. Can be assigned `NaN` so this
         * shorthand is always checked.
         */
        readonly minLookbehind: number,

        /**
         * The key that triggers the completion.
         *
         * If empty, this completion fires instantly.
         */
        readonly trigger: Trigger,

        /** The logic used to match this shorthand to a dynamic, context-aware completion. */
        readonly resolver: CompletionResolver<ScopeKind>,
    ) {}

    static newInstance<ScopeKind extends string>(
        cfg: CompletionFamilyConfig<ScopeKind>,
    ): CompletionFamily<ScopeKind> {
        return new this(cfg.docs, cfg.minLookbehind, cfg.trigger, cfg.resolver)
    }
}

/** Replaces a range of text, using offsets from before any other edit is applied. */
export type LineEdit = {
    readonly begin: number
    readonly end: number
    readonly text: string
}

/** Edits to a document, and where they leave the cursor. */
export type CursorEdit = {
    /** Sorted by position, and never overlapping. */
    readonly edits: readonly LineEdit[]

    /** The offset of the cursor after every edit is applied. */
    readonly cursor: number
}

/** Describes the last edit of a code action, given the text and cursor it resulted in. */
export type ActionFinisher = (text: string, cursor: number) => CursorEdit

/**
 * Configuration parameter for {@link CompletionAction}.
 * @see {@link CompletionAction.newInstance}
 */
export type CompletionActionConfig = {
    /** @see {@link CompletionAction.extensionId} */
    readonly extensionId: string

    /** @see {@link CompletionAction.kind} */
    readonly kind: string

    /** @see {@link CompletionAction.range} */
    readonly range: Range

    /** @see {@link CompletionAction.resolver} */
    readonly resolver: (action: CodeAction) => Command | undefined

    /** @see {@link CompletionAction.name} */
    readonly name?: string

    /** @see {@link CompletionAction.finish} */
    readonly finish?: ActionFinisher
}

/**
 * An edit made by another extension, such as a language server.
 *
 * Only describes the edit, since completion resolvers should not run commands themselves.
 */
export class CompletionAction {
    private constructor(
        /** The extension that makes the edit, such as `rust-lang.rust-analyzer`. */
        readonly extensionId: string,

        /** The kind of code action to request, such as `refactor.extract`. */
        readonly kind: string,

        /** The code to be edited, which must be located before {@link Completion.target}. */
        readonly range: Range,

        /** Returns the command that applies the code action, or `undefined` if it is not the right one. */
        readonly resolver: (action: CodeAction) => Command | undefined,

        /** If not `null`, is given to the symbol at the cursor after the code action is applied. */
        readonly name: string | null,

        /** If not `null`, corrects the result after the symbol is renamed, and moves the cursor. */
        readonly finish: ActionFinisher | null,
    ) {}

    static newInstance(cfg: CompletionActionConfig): CompletionAction {
        return new this(
            cfg.extensionId,
            cfg.kind,
            cfg.range,
            cfg.resolver,
            cfg.name ?? null,
            cfg.finish ?? null,
        )
    }
}

/**
 * Configuration parameter for {@link Completion}.
 * @see {@link Completion.newInstance}
 */
export type CompletionConfig = {
    /** @see {@link Completion.preview} */
    readonly preview: MarkdownString

    /** @see {@link Completion.target} */
    readonly target: Range

    /** @see {@link Completion.snippet} */
    readonly snippet: string

    /** @see {@link Completion.edit} */
    readonly edit?: CursorEdit

    /** @see {@link Completion.action} */
    readonly action?: CompletionActionConfig

    /** @see {@link Completion.errors} */
    readonly errors?: readonly Range[]

    /** @see {@link Completion.warnings} */
    readonly warnings?: readonly Range[]

    /** @see {@link Completion.insertAt} */
    readonly insertAt?: Position

    /** @see {@link Completion.endCursorPos} */
    readonly endCursorPos?: Position

    /** @see {@link Completion.consumesKey} */
    readonly consumesKey?: boolean
}

/** The result of {@link CompletionFamily.resolver}. */
export class Completion {
    private constructor(
        /**
         * A short description of what the completion of the shorthand does.
         *
         * This is created after each match to describe **exactly** how the code is modified.
         * This contrasts with {@link CompletionFamily.docs}, which is a general description of
         * the shorthand or family of shorthands.
         *
         * This is through `expandTabStops` before rendering.
         *
         * This must be given for every completion, even if {@link CompletionFamily.trigger} is `null`,
         * in case future APIs use expose this functionality to the user.
         */
        readonly preview: MarkdownString,

        /** The location of the actual shorthand, which is replaced. */
        readonly target: Range,

        /** The snippet that replaces the {@link target}. */
        readonly snippet: string,

        /** If not `null`, is applied instead of replacing the {@link target}. */
        readonly edit: CursorEdit | null,

        /**
         * The ranges in the source file within `target` that represent tokens
         * in the shorthand that would be replaced with illegal language constructs if triggered.
         *
         * If the trigger is pressed, the completion will fire according to the
         * all parts of the shorthand that are not highlighted as errors, as
         * enforced by the completion resolver.
         */
        readonly errors: readonly Range[] | null,

        /**
         * The ranges in the source file within `target`
         * that represent unoptimal tokens in the shorthand.
         *
         * If the trigger is pressed, the completion will fire according to the
         * all parts of the shorthand that are not highlighted as errors, as
         * enforced by the completion resolver.
         */
        readonly warnings: readonly Range[] | null,

        /**
         * If not `null`, is the position of the snippet to be inserted. Otherwise,
         * the snippet is inserted at the position of the cursor after the target is deleted.
         */
        readonly insertAt: Position | null,

        /** The final position of the cursor after the snippet has been inserted. */
        readonly endCursorPos: Position | null,

        /**
         * If not `null`, is applied after the snippet has been inserted.
         *
         * If it is unavailable, the shorthand is restored.
         */
        readonly action: CompletionAction | null,

        /**
         * If true, the key that was pressed is not typed, and both {@link target} and {@link edit}
         * refer to the document as it was before the key.
         *
         * Only applies to completions without a trigger.
         */
        readonly consumesKey: boolean,
    ) {}

    static newInstance(cfg: CompletionConfig): Completion {
        let errors: readonly Range[] | null = null
        if (cfg.errors) {
            const invalid = cfg.errors.filter(e => !cfg.target.contains(e))
            if (invalid.length > 0) {
                const strings = invalid
                    .map(
                        e =>
                            `(${e.start.line},${e.start.character}:${e.end.line},${e.end.character})`,
                    )
                    .join(', ')
                log.warn(`Error range(s) outside of target: [${strings}]`)
                errors = cfg.errors.filter(e => cfg.target.contains(e))
            } else {
                errors = cfg.errors
            }
        }
        return new this(
            cfg.preview,
            cfg.target,
            cfg.snippet,
            cfg.edit ?? null,
            errors,
            null, //todo warnings
            cfg.insertAt ?? null,
            cfg.endCursorPos ?? null,
            cfg.action ? CompletionAction.newInstance(cfg.action) : null,
            cfg.consumesKey ?? false,
        )
    }
}

/**
 * Captures the local context at the point of an edit. Used by completions
 * to determine whether a completion should be recognized.
 *
 * @see {@link ScopedCompletionContext}
 */
export class CompletionContext<ScopeKind extends string> {
    private _line: Tape

    /** All scopes found at the cursor, ordered from farthest to nearest. */
    private readonly scopesAtCursor: readonly Scope<ScopeKind>[]

    private constructor(
        private readonly document: TextDocument,

        /** The key that was pressed, which is not in the document yet. */
        readonly keyIn: string,

        /** The position after the key is typed. */
        readonly cursor: Position,
        readonly docInfo: DocumentInfo<ScopeKind>,
    ) {
        const keyPos = this.cursor.translate(0, -this.keyIn.length)
        this.scopesAtCursor = this.docInfo.selectScopes(document.offsetAt(keyPos))
        this._line = this.newLineBuffer() // initialize last
    }

    static newInstance<ScopeKind extends string>(
        document: TextDocument,
        keyIn: string,
        cursor: Position,
        docInfo: DocumentInfo<ScopeKind>, // pass here to prevent circular dependency
    ): CompletionContext<ScopeKind> {
        return new this(document, keyIn, cursor, docInfo)
    }

    get line(): Tape {
        return this._line
    }

    get nearestScope(): Scope<ScopeKind> | undefined {
        return this.scopesAtCursor.at(-1)
    }

    resetLine() {
        this._line = this.newLineBuffer()
    }

    private newLineBuffer(): Tape {
        const { text } = this.document.lineAt(this.cursor.line)
        const keyPos = this.cursor.character - this.keyIn.length
        return Tape.over(
            text.slice(0, keyPos) + this.keyIn + text.slice(keyPos),
            0,
            this.docInfo.langInfo.language.idRule,
        )
    }

    /** Returns a tape over the current line up to the cursor. */
    left(): Tape {
        return this._line.before(this.cursor)
    }

    /** Returns a tape over the current line after the cursor. */
    right(): Tape {
        return this._line.after(this.cursor)
    }

    /**
     * Returns the index of the token ending directly before the characters consumed by the tape,
     * or -1 if there is none.
     *
     * The key-in is not part of any token yet, so it must have been consumed.
     *
     * @param tape The reverse of {@link left}.
     */
    tokenBefore(tape: Tape): number {
        const { tokens } = this.docInfo
        const offset = this.document.offsetAt(this.cursor.translate(0, -tape.pos))
        const idx = Token.findNearest(tokens, offset, 'left')
        return tokens[idx]?.end === offset ? idx : -1
    }

    /**
     * Performing a check using this function is faster than declaring a scope selector.
     *
     * Pass an array to check if any pass the test.
     */
    inScope(kind: ScopeKind | readonly ScopeKind[]): boolean {
        if (typeof kind !== 'string') {
            return kind.some(e => this.inScope(e))
        }
        return this.scopesAtCursor.find(e => e.kind === kind) !== undefined
    }

    /**
     * Returns true if `kind` is the scope whose starting index is nearest to the cursor.
     *
     * Pass an array to check if any pass the test.
     */
    isNearestScope(kind: ScopeKind | readonly ScopeKind[]): boolean {
        if (typeof kind !== 'string') {
            return kind.some(e => this.isNearestScope(e))
        }
        return this.scopesAtCursor.at(-1)?.kind === kind
    }
}

/** Created and stored after a shorthand is matched, and recalled once the trigger is pressed. */
export class CompletionStrategy {
    private constructor(
        readonly family: CompletionFamily<string>,
        readonly trigger: Trigger,
        readonly completion: Completion,

        /** The position of the cursor the instance this object was created. */
        readonly pos: Position,
    ) {}

    static newInstance(
        family: CompletionFamily<string>,
        trigger: Trigger,
        completion: Completion,
        pos: Position,
    ): CompletionStrategy {
        return new this(family, trigger, completion, pos)
    }

    /** Returns the Markdown string for the completion preview, with placeholders made fancy. */
    preview(): MarkdownString {
        const preview = this.completion.preview.value
        return new MarkdownString(
            preview
                .replace('$0', '/* stop here */')
                .replace(/\$\{?(\d)(?::.*?\})?/, '/* placeholder $1 */'),
        )
    }
}
