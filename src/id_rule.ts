import { ALPHA, DIGIT } from '@/utils/constants'
import { Member } from '@/utils/types'

/** Any input to {@link IdRule.resolve}. */
export type IdRuleResolvable = IdRule | Member<typeof IdRulePreset> | [string, string, boolean?]

// characters outside of the BMP are tested one half (surrogate) at a time, so any half is allowed
const UNICODE_BEGIN = /[\p{XID_Start}\p{Surrogate}]/u
const UNICODE_PART = /[\p{XID_Continue}\p{Surrogate}]/u

/** Contains the possiblities for the first and subsequent characters in an identifier. */
export class IdRule {
    private constructor(
        readonly beginPool: string,
        readonly partPool: string,

        /** If true, non-ASCII letters and digits are also allowed. */
        readonly isUnicode: boolean,
    ) {}

    isBegin(ch: string): boolean {
        return this.beginPool.includes(ch) || (this.isUnicode && UNICODE_BEGIN.test(ch))
    }

    isPart(ch: string): boolean {
        return this.partPool.includes(ch) || (this.isUnicode && UNICODE_PART.test(ch))
    }

    static newInstance(beginPool: string, partPool: string, isUnicode = false): IdRule {
        return new this(beginPool, partPool, isUnicode)
    }

    /**
     * Presets:
     * - `STRICT`: ["", ""]
     * - `C_LIKE`: [ALPHA + "_", ALPHA + DIGIT + "_"]
     */
    static resolve(key: IdRuleResolvable): IdRule {
        if (key instanceof IdRule) {
            return key
        }
        return typeof key === 'string' ? IdRulePreset[`__${key}`] : IdRule.newInstance(...key)
    }
}

/**
 * # API
 *
 * Members should not be accessed directly,
 * but should instead be obtained from {@link Language.resolve}.
 */
export class IdRulePreset {
    // https://stackoverflow.com/a/3609335/14178487
    /** Ensures identifiers never occur next to any starting or partial characters. */
    static __STRICT = IdRule.newInstance('', '')

    static __C_LIKE = IdRule.newInstance(ALPHA + '_', ALPHA + DIGIT + '_')
}
