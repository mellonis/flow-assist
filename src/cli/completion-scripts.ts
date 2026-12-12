// The shell side of the CLI's completion: `flow-assist completion <shell>` prints one
// of these. Each is a thin seam between the shell's Tab and
// `command flow-assist __complete <prior words…> <prefix>` — it hands over the words before
// the cursor and the word being typed as separate arguments, the prefix quoted so an
// empty one reaches the CLI as an empty word (that is every `X <TAB>` case). The
// CLI answers candidate words, one per line; the shell inserts them LITERALLY — never
// re-split, globbed or substituted — and where none is answered it steps aside for
// the shell's own file completion.

const ZSH = `#compdef flow-assist

# Tab completion for the flow-assist CLI, through \`command flow-assist __complete\`:
# the words before the cursor, then the word being typed.
_flow_assist() {
  local -a prior all candidates
  local w
  prior=(\${words[2,$((CURRENT-1))]})
  all=("\${(@f)$(command flow-assist __complete "\${prior[@]}" "\${words[CURRENT]}" 2>/dev/null)}")
  candidates=()
  for w in "\${all[@]}"; do
    [[ -n $w ]] && candidates+=("$w")
  done
  if (( \${#candidates} )); then
    compadd -- "\${candidates[@]}"
  else
    _files
  fi
}
# Works sourced from an fpath (#compdef above) or straight from a shell.
if (( $+functions[compdef] )); then
  compdef _flow_assist flow-assist
fi
`;

// No "compgen -W": a wordlist is split and each word substituted (a candidate
// carrying $(…), ~ or a glob would be run or expanded at the Tab press). Lines are
// read as they came and compared as text.
const BASH = `# Tab completion for the flow-assist CLI, through \`command flow-assist __complete\`.
_flow_assist_complete() {
  local cur c
  local -a prior
  cur="\${COMP_WORDS[COMP_CWORD]}"
  prior=("\${COMP_WORDS[@]:1:$((COMP_CWORD-1))}")
  COMPREPLY=()
  while IFS= read -r c; do
    [[ -n $c && $c == "$cur"* ]] && COMPREPLY+=("$c")
  done < <(command flow-assist __complete "\${prior[@]}" "\${cur}" 2>/dev/null)
}
# -o bashdefault -o default: an empty answer falls back to file names (\`pipeline run <file>\`).
complete -o bashdefault -o default -F _flow_assist_complete flow-assist
`;

// \`commandline -xpc\` gives the tokens of the current process up to BUT EXCLUDING the
// token being completed (fish's commandline docs) — the in-progress token is only in
// \`commandline -ct\`. The command name is not one of its own arguments.
const FISH = `# Tab completion for the flow-assist CLI, through \`command flow-assist __complete\`.
function __flow_assist_complete
    set -l tokens (commandline -xpc)
    set -l cur (commandline -ct)
    if test (count $tokens) -gt 0
        set -e tokens[1]
    end
    command flow-assist __complete $tokens "$cur"
end
# No -f: with nothing to insert the shell's file completion answers.
complete -c flow-assist -a '(__flow_assist_complete)'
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
