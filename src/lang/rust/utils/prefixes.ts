//! Words that begin a completion and are followed by others, such as a name.
//!
//! Keeps completions from competing for the same words: `extract_function.ts` looks for its prefix,
//! while `match_name.ts` does not combine any of them with the words around it.

/** Extracts a function: `a + b x my sum`. */
export const EXTRACT_PREFIX = 'x'

/**
 * Every word that begins a completion if it comes after code.
 *
 * Any new one should be added here, so that it is not combined with the words around it.
 */
export const COMPLETION_PREFIXES: readonly string[] = [EXTRACT_PREFIX]
