//! Tab completion for `pairlobby spawn` in bash and zsh. The script the shell loads asks
//! `pairlobby __complete` for matches, which uses the same completer as `/spawn` in chat.

import {completeAgentCommand} from './spawn-options.js';
import type {ModelCatalog} from './model-catalog.js';

export const COMPLETION_HELP = `pairlobby completion bash|zsh   print a script that completes pairlobby spawn: runtimes, flags, models and effort levels
  bash: add  eval "$(pairlobby completion bash)"  to ~/.bashrc
  zsh:  add  eval "$(pairlobby completion zsh)"  to ~/.zshrc, after compinit`;

const BASH = `_pairlobby_complete() {
    local IFS=$'\\n'
    COMPREPLY=($(pairlobby __complete "\${COMP_WORDS[@]:1:COMP_CWORD}" 2>/dev/null))
}
complete -o default -F _pairlobby_complete pairlobby
`;

const ZSH = `_pairlobby_complete() {
    local out
    out="$(pairlobby __complete "\${(@)words[2,CURRENT]}" 2>/dev/null)"
    if [[ -n "$out" ]]; then
        compadd -Q -- "\${(@f)out}"
    else
        _files
    fi
}
compdef _pairlobby_complete pairlobby
`;

export function completionScript(shell: string | undefined): string | undefined {
    return shell === 'bash' ? BASH : shell === 'zsh' ? ZSH : undefined;
}

/** `words` are the command line after `pairlobby`, as typed, ending with the word being completed. */
export function shellCompletions(words: string[], catalog?: ModelCatalog): string[] {
    if (words[0] !== 'spawn' || words.length < 2) {
        return [];
    }
    const line = `/${words.join(' ')}`;
    const start = line.lastIndexOf(' ') + 1;
    const matches = completeAgentCommand(line, {cli: true, ...(catalog ? {catalog} : {})}) ?? [];
    return matches.map((match) => match.slice(start).trimEnd());
}
