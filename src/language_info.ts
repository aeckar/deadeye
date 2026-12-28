//! Decouple from service file to resolve circular dependency through '@/schema/completions'.
import { AsiResolver } from '@/document_info'
import { CompletionRegistry } from '@/schema/completions'
import { ScopeRegistry } from '@/schema/scopes'
import { Syntax } from '@/schema/syntax'

class LanguageInfo<ScopeKind extends string> {
    private constructor(
        readonly completions: CompletionRegistry<ScopeKind>,
        readonly language: Syntax,
        readonly scopes: ScopeRegistry<ScopeKind>,
        readonly asi: AsiResolver | null,
    ) {}

    static newInstance<ScopeKind extends string>(
        completions: CompletionRegistry<ScopeKind>,
        language: Syntax,
        scopes: ScopeRegistry<ScopeKind>,
        asi: AsiResolver | null = null,
    ): LanguageInfo<ScopeKind> {
        return new this<ScopeKind>(completions, language, scopes, asi)
    }
}

export default LanguageInfo
