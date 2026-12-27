//! Scope data structure.
//!
//! Common dependency to both completion and scope registry schemas.
import { Span } from '@/utils/strings'

/**
 * A member in the scope tree at a particular position in a file.
 *
 * Usage of type parameter `ScopeKind` ensures both:
 * 1. Intellisense recommends a pool of possible scopes
 * 2. Scope language is enforced at compile-time
 */
class Scope<ScopeKind extends string> extends Span {
    private constructor(
        /** The type of scope, as defined in `lang/<langId>/scopes.ts`. */
        readonly kind: ScopeKind,

        /**
         * The position of the first character of the scope marker
         * (`if`, `fn`, `impl`, `mod`, etc.), which is primarily useful to hot completions
         * that modify the scope signature.
         *
         * @see {@link markerIdx}
         */
        readonly markerPos: number,

        /**
         * The index of the marker token in the token stream.
         *
         * @see {@link markerPos}
         */
        readonly markerIdx: number,

        begin: number,
        end: number,
    ) {
        super(begin, end)
    }

    toString(): string {
        return `${this.kind}(#${this.markerIdx},${this.markerPos},${super.toString()})`
    }

    static newInstance<ScopeKind extends string>(
        kind: ScopeKind,
        markerPos: number,
        markerIdx: number,
        begin: number,
        end: number,
    ): Scope<ScopeKind> {
        return new this(kind, markerPos, markerIdx, begin, end)
    }
}

export default Scope
