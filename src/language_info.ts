//! Decouple from service file to resolve circular dependency through '@/schema/completions'.
import { AsiResolver } from '@/document_info'
import { CompletionRegistry } from '@/schema/completions'
import { ScopeRegistry } from '@/schema/scopes'
import { Syntax } from '@/schema/syntax'

class LanguageInfo<ScopeKind extends string> {
    private _openBrackets: Syntax | undefined

    private constructor(
        readonly completions: CompletionRegistry<ScopeKind>,
        readonly language: Syntax,
        readonly scopes: ScopeRegistry<ScopeKind>,
        readonly asi: AsiResolver | undefined,
    ) {}

    get openBrackets(): Syntax {
        if (!this._openBrackets) {
            this._openBrackets = this.language.select(/OPEN_.*/g)
        }
        return this._openBrackets
    }

    static newInstance<ScopeKind extends string>(
        completions: CompletionRegistry<ScopeKind>,
        language: Syntax,
        scopes: ScopeRegistry<ScopeKind>,
        asi?: AsiResolver,
    ): LanguageInfo<ScopeKind> {
        return new this<ScopeKind>(completions, language, scopes, asi)
    }
}

export default LanguageInfo
