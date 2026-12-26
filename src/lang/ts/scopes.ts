import tsLanguage from '@/lang/ts/syntax'
import {
    either,
    eitherBefore,
    eitherOpen,
    eitherParent,
    noneOpen,
    ScopeRegistry,
} from '@/schema/scopes'
import { CURLIES } from '@/utils/constants'

/**
 * Completion resolvers should treat `function` and `method` scopes as the same,
 * since their separation exists only as a parser quirk.
 */
const tsScopes = ScopeRegistry.newInstance(() => tsLanguage, {
    type: {
        require: [either('KW_TYPE')],
        boundaries: ['SEMICOLON'],
    },
    namespace: {
        require: [either('KW_NAMESPACE', 'KW_MODULE')],
        boundaries: [CURLIES],
    },
    interface: {
        require: [either('KW_INTERFACE')],
        boundaries: [CURLIES],
    },
    class: {
        require: [either('KW_CLASS')],
        boundaries: [CURLIES],
    },
    function: {
        require: [either('KW_FUNCTION', 'KW_GET', 'KW_SET', 'KW_CONSTRUCTOR')],
        boundaries: [CURLIES],
    },
    binding: {
        require: [either('KW_VAR', 'KW_LET', 'KW_CONST')],
        boundaries: ['SEMICOLON'],
    },
    assignment: {
        require: [either('EQUALS'), eitherOpen('binding')],
        boundaries: ['SEMICOLON'],
        flatten: ['binding'],
        once: true,
    },
    conditional: {
        require: [either('KW_IF')],
        boundaries: [CURLIES],
    },
    else: {
        require: [either('KW_ELSE')],
        boundaries: [CURLIES],
        flatten: ['conditional'],
    },
    typeAnno: {
        require: [either('COLON')],
        boundaries: ['CLOSE_PAREN', 'CLOSE_CURLY', 'CLOSE_ANGLE', 'COMMA', 'EQUALS', 'SEMICOLON'],
    },
    // objectType: {},
    objectLiteral: {
        require: [
            either('OPEN_CURLY'),
            noneOpen('type'),
            eitherParent('assignment', 'function', 'method', '*'),
        ],
        boundaries: ['CLOSE_CURLY'],
    },
    field: {
        require: [
            either('ID'),
            eitherBefore('COLON', 'SEMICOLON', 'EQUALS'),
            eitherParent('class', 'interface', 'objectLiteral'),
        ],
        boundaries: ['SEMICOLON'],
    },
    method: {
        require: [
            either('ID'),
            eitherBefore('OPEN_ANGLE', 'OPEN_PAREN'),
            eitherParent('class', 'interface', 'objectLiteral'),
        ],
        boundaries: [CURLIES],
    },
    async: {
        require: [either('KW_ASYNC')],
        boundaries: [CURLIES],
        flatten: ['function'],
    },
    loop: {
        require: [either('KW_FOR', 'KW_DO')],
        boundaries: [CURLIES],
        terminators: ['SEMICOLON'],
    },
    enum: {
        require: [either('KW_ENUM')],
        boundaries: [CURLIES],
    },
    switch: {
        require: [either('KW_SWITCH')],
        boundaries: [CURLIES],
    },
    try: {
        require: [either('KW_TRY')],
        boundaries: [CURLIES],
    },
    catch: {
        require: [either('KW_CATCH', 'KW_FINALLY')],
        boundaries: [CURLIES],
    },
})

export default tsScopes
