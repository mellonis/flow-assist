// The shell side of the CLI's completion: `flow-assist completion <shell>` prints one
// of these. Each is a thin seam between the shell's Tab and
// `flow-assist __complete <prior words…> <prefix>` — it hands over the words before
// the cursor and the word being typed as separate arguments, the prefix quoted so an
// empty one reaches the CLI as an empty word (that is every `X <TAB>` case). The
// CLI answers candidate words, one per line; the shell filters nothing itself.

const ZSH = `#compdef flow-assist

# Tab completion for the flow-assist CLI, through \`flow-assist __complete\`:
# the words before the cursor, then the word being typed.
_flow_assist() {
  local -a prior candidates
  prior=(\${words[2,$((CURRENT-1))]})
  candidates=("\${(@f)$(flow-assist __complete "\${prior[@]}" "\${words[CURRENT]}" 2>/dev/null)}")
  (( \${#candidates} )) && compadd -- "\${candidates[@]}"
}
# Works sourced from an fpath (#compdef above) or straight from a shell.
if (( $+functions[compdef] )); then
  compdef _flow_assist flow-assist
fi
`;

const BASH = `# Tab completion for the flow-assist CLI, through \`flow-assist __complete\`.
_flow_assist_complete() {
  local cur out
  local -a prior
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prior=("\${COMP_WORDS[@]:1:$((COMP_CWORD-1))}")
  out="$(flow-assist __complete "\${prior[@]}" "\${cur}" 2>/dev/null)"
  COMPREPLY=( $(compgen -W "$out" -- "$cur") )
}
complete -F _flow_assist_complete flow-assist
`;

const FISH = `# Tab completion for the flow-assist CLI, through \`flow-assist __complete\`.
function __flow_assist_complete
    set -l tokens (commandline -opc)
    set -l cur (commandline -ct)
    # The partial word travels as the prefix below, and the command name is
    # not one of its own arguments.
    if test -n "$cur"; and test (count $tokens) -gt 0
        set -e tokens[-1]
    end
    if test (count $tokens) -gt 0
        set -e tokens[1]
    end
    flow-assist __complete $tokens "$cur"
end
complete -c flow-assist -f -a '(__flow_assist_complete)'
`;

// The script for a shell, or null for one this build does not know.
export function completionScript(shell: string): string | null {
  switch (String(shell ?? '').toLowerCase()) {
    case 'zsh': return ZSH;
    case 'bash': return BASH;
    case 'fish': return FISH;
    default: return null;
  }
}
