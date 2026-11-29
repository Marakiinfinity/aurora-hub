#!/usr/bin/env bash
# PreToolUse hook of Claude Code (.claude/settings.json): runs before every
# Bash command, and every file an agent reads, searches or writes with its
# tools, and refuses the few that break
# an absolute rule of AGENTS.md, naming what to do instead. A rule in a file
# can be forgotten in a long session; this cannot. Only the agents' tool
# calls come here: never a human's own terminal. AGENTS.md, "What your tool
# refuses". Port of the Aurora Viewer's .claude/hooks/shell-rules.sh: its
# reading of the input, with the Hub's rules.
#
# It refuses:
# - a forced push, a push to main (or of every branch), and any change to the
#   pr-screenshots branch but through scripts/pr-screenshots.sh;
# - reading or touching ./secrets/, and scripts/init-secrets.sh;
# - npm, npx, node, yarn or pnpm run on the machine itself: they go through
#   scripts/npm.sh, in a container.
# It doesn't refuse merging a pull request: that is the human's to ask for.
#
# The hook's JSON arrives on stdin. Exit 3 refuses the call, with one line on
# stderr for Claude; exit 0 says nothing and leaves the call to the usual
# permission checks. The command line of .claude/settings.json turns that 3
# into the 2 Claude Code reads as a refusal, and any other code into 0: a
# broken hook lets everything through, it never refuses everything.
# Tested by test/tooling/agent-hook.test.ts.
#
# It runs before every call, so:
# - builtins only (no cat, sed, jq: one more process each);
# - whatever it does not understand goes through;
# - it reads commands where they start (after ; & | ( { ` and a new line),
#   not inside the text of another command, and skips the lines of a
#   here-document: a file written that way may talk of secrets/;
# - the input is decoded in pieces: bash slows down badly on long texts.
# Bash 3.2 (macOS) to 5: no ${var,,}, no associative array.

LC_ALL=C

# In blocks where bash can (`read -N`, bash 4.1 and later); an older one
# refuses the option and reads the whole input one byte at a time.
input=
while IFS= read -r -N 65536 block 2> /dev/null; do input+=$block; done
input+=$block
[[ -n $input ]] || IFS= read -r -d '' input
case $input in
    *push* | *pr-screenshots* | *secrets* | *npm* | *npx* | *node* | *yarn* | *pnpm*) ;;
    *) exit 0 ;;
esac

# A Bash call carries a command; Read, Edit and Write a file; Grep a folder.
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"([A-Za-z]+)"'
[[ $input =~ $re_tool ]] || exit 0
case ${BASH_REMATCH[1]} in
    Bash) key=command ;;
    Read | Edit | Write) key=file_path ;;
    Grep) key=path ;;
    *) exit 0 ;;
esac

nl=$'\n'
dq='"'
backslash='\'
# Stand-ins while the JSON text is decoded: an escaped backslash, an escaped
# quote, and a quote of the JSON itself.
esc_backslash=$'\002'
esc_quote=$'\003'
quote=$'\004'

# The JSON text with its escapes decoded, piece by piece. Once the escaped
# quotes are set aside, the quotes left are the JSON's own. A piece never
# ends inside an escape: the backslash that opens one waits for the next.
piece_size=4096
text=
held=
length=${#input}
for ((at = 0; at < length; at += piece_size)); do
    piece=$held${input:at:piece_size}
    held=
    piece=${piece//\\\\/$esc_backslash}
    case $piece in *\\) held=$backslash piece=${piece%?} ;; esac
    piece=${piece//\\\"/$esc_quote}
    piece=${piece//\"/$quote}
    piece=${piece//\\n/$nl}
    piece=${piece//\\r/}
    piece=${piece//\\t/ }
    piece=${piece//$esc_quote/$dq}
    text+=${piece//$esc_backslash/$backslash}
done
text+=$held

# tool_input's value: the text between the quotes that follow its key and
# its colon. Word splitting on the JSON's quotes reaches it in one pass.
re_colon='^[[:space:]]*:[[:space:]]*$'
set -f
IFS=$quote
expect=key
cmd=
found=
for field in $text; do
    case $expect in
        value)
            cmd=$field
            found=yes
            break
            ;;
        colon)
            if [[ $field =~ $re_colon ]]; then
                expect=value
                continue
            fi
            ;;
    esac
    if [[ $field == "$key" ]]; then expect=colon; else expect=key; fi
done
[[ -n $found ]] || exit 0

refuse() {
    # Claude Code shows it after "hook error: [this command]:"
    printf '%s\n' "Refused by a rule of this repository, not a failure: $1" >&2
    exit 3
}

no_secrets='./secrets/ is the human'"'"'s: an agent never reads, writes or lists it, and never runs scripts/init-secrets.sh (AGENTS.md, rule 1).'

if [[ $key != command ]]; then
    re_secret_path='(^|/)secrets(/|$)'
    if [[ $cmd =~ $re_secret_path ]]; then refuse "$no_secrets"; fi
    exit 0
fi

# --- Command by command ---------------------------------------------------------
# What may stand before the program: a wrapper word, VAR=value assignments.
# Then its folder (group 4), its name (5) and its arguments (6).
re_command='^[[:space:]]*((time|sudo|command|exec|env|nohup)[[:space:]]+)*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*([^[:space:]]*/)?([^[:space:]/]+)(.*)$'
# A path into secrets/: ./secrets/x, secrets/, /srv/hub/secrets/x.
re_secret='(^|[[:space:]"'"'"'=<>:])([^[:space:]"'"'"']*/)?secrets/'
re_secret_dir='^[[:space:]]*(\./)?secrets/?[[:space:]]*$'
# The start of a here-document (not a here-string), and its word.
re_heredoc='<<-?[[:space:]]*["'"'"']?([A-Za-z_][A-Za-z0-9_]*)'
# git's own options before its subcommand: -C <dir>, -c <name=value>, --x=y.
re_git='^[[:space:]]*((-C|-c)[[:space:]]+[^[:space:]]+[[:space:]]+|--[a-z-]+(=[^[:space:]]+)?[[:space:]]+|-[a-z][[:space:]]+)*([a-z-]+)(.*)$'
re_force='(^|[[:space:]])(--force|--force-with-lease(=[^[:space:]]*)?|--force-if-includes|-[A-Za-z]*f[A-Za-z]*|\+[^[:space:]]+)([[:space:]]|$)'
re_main='(^|[[:space:]:])(refs/heads/)?main([[:space:]]|$)|(^|[[:space:]])--(all|mirror)([[:space:]]|$)'
re_screenshots='(^|[[:space:]/:])pr-screenshots([[:space:]]|$)'

# Word splitting again, on what a command can start after.
heredoc=
IFS=$nl';&|({`'
for part in $cmd; do
    if [[ -n $heredoc ]]; then
        trimmed=${part#"${part%%[![:space:]]*}"}
        trimmed=${trimmed%"${trimmed##*[![:space:]]}"}
        [[ $trimmed == "$heredoc" ]] && heredoc=
        continue
    fi
    [[ $part =~ $re_heredoc ]] && heredoc=${BASH_REMATCH[1]}
    [[ $part =~ $re_command ]] || continue
    name=${BASH_REMATCH[5]}
    args=${BASH_REMATCH[6]}
    if [[ $name == init-secrets.sh || $args =~ $re_secret ]]; then refuse "$no_secrets"; fi
    case $name in
        cd | pushd | ls | cat | less | head | tail | cp | mv | rm | find | tar)
            # A word of its own: `cd secrets`, `ls secrets`.
            for word in ${args// /$nl}; do
                if [[ $word =~ $re_secret_dir ]]; then refuse "$no_secrets"; fi
            done
            ;;
        npm | npx | node | yarn | pnpm | corepack)
            refuse 'Node runs in a container here: scripts/npm.sh <npm arguments> (scripts/npm.sh test, scripts/npm.sh run lint, scripts/npm.sh npx tsx <file>). CONTRIBUTING.md, "Set up".'
            ;;
        git)
            [[ $args =~ $re_git ]] || continue
            sub=${BASH_REMATCH[4]}
            rest=${BASH_REMATCH[5]}
            case $sub in
                push)
                    if [[ $rest =~ $re_force ]]; then
                        refuse 'no forced push here: bring main in with "git fetch origin && git merge origin/main", then a plain "git push" (pr-screenshots is never force-pushed either).'
                    fi
                    if [[ $rest =~ $re_main ]]; then
                        refuse 'never push to main, nor every branch at once: push your task'"'"'s branch ("git push -u origin HEAD") and open a pull request (AGENTS.md, rule 5).'
                    fi
                    if [[ $rest =~ $re_screenshots ]]; then
                        refuse 'the pr-screenshots branch is pushed only by scripts/pr-screenshots.sh <image>... (CONTRIBUTING.md, "Screenshots").'
                    fi
                    ;;
                log | show | diff | fetch | ls-tree | ls-remote | cat-file | rev-parse | rev-list | blame | grep | status) ;;
                *)
                    if [[ $rest =~ $re_screenshots ]]; then
                        refuse 'never check out, merge, rebase or branch from pr-screenshots: scripts/pr-screenshots.sh <image>... adds to it, and git show origin/pr-screenshots:<path> reads it (CONTRIBUTING.md, "Screenshots").'
                    fi
                    ;;
            esac
            ;;
    esac
done
exit 0
