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
# - reading or touching ./secrets/, and scripts/init-secrets.sh; printing
#   gh's token;
# - npm, npx, node, yarn or pnpm run on the machine itself: they go through
#   scripts/npm.sh, in a container;
# - a merge but through scripts/merge-pr.sh, which first checks CodeRabbit's
#   review and threads (--admin would skip them), and closing CodeRabbit's
#   threads or asking it to approve: it resolves them itself once convinced.
# Whether to merge stays the human's to say: the hook can't know it.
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
# - it reads commands where they start (after ; & | ( { ` and a new line,
#   outside quotes), not inside the text of another command, and skips the
#   lines of a here-document: a file written that way may talk of secrets/;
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
    *push* | *pr-screenshots* | *secrets* | *npm* | *npx* | *node* | *yarn* | *pnpm* | *corepack* | *auth* | *[Mm][Ee][Rr][Gg][Ee]* | *[Rr][Ee][Ss][Oo][Ll][Vv][Ee]* | *[Cc][Oo][Dd][Ee][Rr][Aa][Bb][Bb][Ii][Tt]*) ;;
    *) exit 0 ;;
esac

# A Bash call carries a command; Read, Edit and Write a file; Grep a
# folder; Glob a pattern.
re_tool='"tool_name"[[:space:]]*:[[:space:]]*"([A-Za-z]+)"'
[[ $input =~ $re_tool ]] || exit 0
case ${BASH_REMATCH[1]} in
    Bash) key=command ;;
    Read | Edit | Write) key=file_path ;;
    Grep) key=path ;;
    Glob) key=pattern ;;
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
# A path that is secrets/ or inside it: secrets, ./secrets/x, /srv/hub/secrets.
re_secret_word='^(.*/)?secrets(/.*)?$'

if [[ $key != command ]]; then
    if [[ $cmd =~ $re_secret_word ]]; then refuse "$no_secrets"; fi
    exit 0
fi

# --- The text of the command --------------------------------------------------
# 1. The lines of a here-document are text, not commands: a file written that
#    way may talk of secrets/ or npm. They go, and the rest of their line
#    stays (`cat <<EOF; npm test`). `<<<` (a here-string) and `1<<b`
#    (arithmetic) start none: the `<<` stands after a space.
re_heredoc='(^|[[:space:]])<<-?[[:space:]]*["'"'"']?([A-Za-z_][A-Za-z0-9_-]*)'
kept=
heredoc=
IFS=$nl
for line in $cmd; do
    if [[ -n $heredoc ]]; then
        trimmed=${line#"${line%%[![:space:]]*}"}
        trimmed=${trimmed%"${trimmed##*[![:space:]]}"}
        [[ $trimmed == "$heredoc" ]] && heredoc=
        continue
    fi
    [[ $line =~ $re_heredoc ]] && heredoc=${BASH_REMATCH[2]}
    kept+=$line$nl
done

# 2. Inside quotes, what would end a command does not: a commit message, a
#    PR body or a GraphQL query may hold ; | ( or a new line. Those
#    characters become a stand-in there, so the splitting below keeps the
#    quoted text in the command it belongs to. The quotes themselves stay.
#    Each step jumps to the next quote: the text is never walked character
#    by character.
held=$'\005'
re_open='^([^"'"'"']*)(["'"'"'])(.*)$'
re_single="^([^']*)'(.*)$"
re_double='^((\\.|[^"\\])*)"(.*)$'
text=
rest=$kept
while [[ $rest =~ $re_open ]]; do
    text+=${BASH_REMATCH[1]}
    q=${BASH_REMATCH[2]}
    rest=${BASH_REMATCH[3]}
    if [[ $q == "'" && $rest =~ $re_single ]]; then
        inner=${BASH_REMATCH[1]} rest=${BASH_REMATCH[2]}
    elif [[ $q == '"' && $rest =~ $re_double ]]; then
        inner=${BASH_REMATCH[1]} rest=${BASH_REMATCH[3]}
    else
        inner=$rest rest=
    fi
    for c in "$nl" ';' '&' '|' '(' ')' '{' '`'; do inner=${inner//"$c"/$held}; done
    text+=$q$inner$q
done
text+=$rest

# --- Command by command ---------------------------------------------------------
# What may stand before the program: a shell keyword or a wrapper word with
# its options, VAR=value assignments. Then its folder (group 5), its name (6)
# and its arguments (7).
re_command='^[[:space:]]*((if|then|else|elif|do|while|until|!|time|sudo|command|builtin|exec|env|nohup)([[:space:]]+-[^[:space:]]+)*[[:space:]]+)*([A-Za-z_][A-Za-z0-9_]*=[^[:space:]]*[[:space:]]+)*\\?([^[:space:]]*/)?([^[:space:]/]+)(.*)$'
# A redirection into or out of secrets/, whatever the program.
re_secret_redirect='[<>][[:space:]]*["'"'"']?([^[:space:]"'"'"']*/)?secrets(/|[[:space:]"'"'"']|$)'
# git's own options before its subcommand: -C <dir>, -c <name=value>, --x=y.
re_git='^[[:space:]]*((-C|-c)[[:space:]]+[^[:space:]]+[[:space:]]+|--[a-z-]+(=[^[:space:]]+)?[[:space:]]+|-[a-z][[:space:]]+)*([a-z-]+)(.*)$'
re_force='(^|[[:space:]])(--force|--force-with-lease(=[^[:space:]]*)?|--force-if-includes|-[A-Za-z]*f[A-Za-z]*|\+[^[:space:]]+)([[:space:]]|$)'
re_main='(^|[[:space:]:])(refs/heads/)?main([[:space:]]|$)|(^|[[:space:]])--(all|mirror)([[:space:]]|$)'
re_screenshots='(^|[[:space:]/:])pr-screenshots([[:space:]]|$)'
re_token='(^|[[:space:]])auth[[:space:]]+token([[:space:]]|$)|--show-token'
# gh's own options around pr merge: -R <repo>, --repo <repo>, --repo=<repo>.
re_gh_repo='((-R|--repo)[[:space:]]+[^[:space:]]+[[:space:]]+|--repo=[^[:space:]]+[[:space:]]+)*'
re_gh_merge='^[[:space:]]*'$re_gh_repo'pr[[:space:]]+'$re_gh_repo'merge([[:space:]]|$)'
re_quoted='"[^"]*"|'"'"'[^'"'"']*'"'"
re_word_only='^[^[:space:]"'"'"'\\]*$'
# What the shell may turn into other words: an expansion ($X, ${X}), a
# glob or a brace list can become -t, and a backslash or a stray quote
# joins words.
re_unread='["'"'"'\\$*?[{~]'
# Turning an auto-merge off is no merge, but only --disable-auto as an
# argument of its own: inside a quoted value (--subject "fix --disable-auto")
# or as the value of an option that takes one (--subject --disable-auto,
# -dt --disable-auto), gh still merges. Quotes are read as the shell joins them ("--disable-auto" is
# the option, ''--disable-auto glued to --subject is its value); a value with
# a space becomes one word, and what can't be read here (re_unread) counts as
# a merge.
merge_off() {
    local rest=$1 read= quoted inner word prev= IFS=$' \t'
    while [[ $rest =~ $re_quoted ]]; do
        quoted=${BASH_REMATCH[0]}
        inner=${quoted:1:${#quoted}-2}
        read+=${rest%%"$quoted"*}
        if [[ $inner =~ $re_word_only ]]; then read+=$inner; else read+=value; fi
        rest=${rest#*"$quoted"}
    done
    read+=$rest
    if [[ $read =~ $re_unread ]]; then return 1; fi
    for word in $read; do
        if [[ $word == --disable-auto ]]; then
            # Only after a word that takes no value: a plain word, --x=y, or
            # one of merge's switches. An option that may take a value takes
            # this one, -dt too (-d -t, the subject).
            case $prev in
                [!-]* | --*=* | --admin | --auto | --delete-branch | --disable-auto | --merge | --rebase | --squash) return 0 ;;
            esac
            if [[ $prev =~ ^-[dmrs]+$ ]]; then return 0; fi
        fi
        prev=$word
    done
    return 1
}
# The REST merge is a PUT on pulls/<n>/merge (a query string may follow); a
# GET there only asks whether it merged. gh api sends GET unless a method
# flag names another (the last one wins, -iX is -i -X), or a field or
# --input makes it a POST. Every method flag must say GET: one gh can't be
# read from here (-X "$m") counts as a merge. The GraphQL merges too.
re_api_merge='(^|[[:space:]])api[[:space:]].*pulls/[^[:space:]]+/merge([?#/[:space:]"'"'"']|$)'
re_api_method='(^|[[:space:]])(-i*X|--method)(=|[[:space:]]+)?["'"'"']?([^[:space:]"'"'"']*)'
re_api_body='(^|[[:space:]])(-[fF]|--field|--raw-field|--input)'
re_gql_merge='(^|[^a-z])(mergepullrequest|enablepullrequestautomerge)([^a-z]|$)'
# Only gh api sends a GraphQL mutation: a search that names one reads.
re_gh_api='^[[:space:]]*'$re_gh_repo'api([[:space:]]|$)'
# The gh commands that write a comment or a mutation: a search or a read that
# names resolveReviewThread resolves nothing.
re_gh_writer='^[[:space:]]*'$re_gh_repo'(api|(pr|issue)[[:space:]]+'$re_gh_repo'(comment|review|create|edit))([[:space:]]|$)'
# Read without regard to case: @CodeRabbitAI is the same app.
re_resolve='(^|[^a-z])resolvereviewthread|@coderabbitai[[:space:]]+(resolve|approve)'

IFS=$nl';&|({`'
for part in $text; do
    [[ $part =~ $re_command ]] || continue
    name=${BASH_REMATCH[6]}
    args=${BASH_REMATCH[7]}
    if [[ $name == init-secrets.sh || $part =~ $re_secret_redirect ]]; then refuse "$no_secrets"; fi
    case $name in
        cat | less | more | head | tail | cp | mv | rm | ls | find | tar | zip | stat | file | wc | xxd | od | base64 | \
            tee | touch | chmod | chown | ln | source | . | sed | awk | sort | diff | vi | vim | nano | code | \
            grep | egrep | fgrep | rg | cd | pushd)
            # Any of its words: cat secrets/x, ls /srv/hub/secrets, cd secrets.
            # A search's first word is its pattern: grep secrets/ docs/ reads docs.
            pattern=
            case $name in grep | egrep | fgrep | rg) pattern=yes ;; esac
            IFS=$' \t'
            for word in $args; do
                word=${word//[\"\']/}
                if [[ -n $pattern && $word != -* ]]; then pattern=; continue; fi
                if [[ $word =~ $re_secret_word ]]; then refuse "$no_secrets"; fi
            done
            IFS=$nl';&|({`'
            ;;
        npm | npx | node | yarn | pnpm | corepack)
            refuse 'Node runs in a container here: scripts/npm.sh <npm arguments> (scripts/npm.sh test, scripts/npm.sh run lint, scripts/npm.sh npx tsx <file>). CONTRIBUTING.md, "Set up".'
            ;;
        gh)
            if [[ $args =~ $re_token ]]; then
                refuse 'that prints gh'"'"'s token: an agent never reads one (AGENTS.md, rule 1). gh auth status tells whether gh is signed in.'
            fi
            merge=
            if [[ $args =~ $re_gh_merge ]] && ! merge_off "$args"; then merge=yes; fi
            shopt -s nocasematch
            if [[ $args =~ $re_api_merge ]]; then
                rest=$args
                methods=
                while [[ $rest =~ $re_api_method ]]; do
                    methods=yes
                    [[ ${BASH_REMATCH[4]} == get ]] || merge=yes
                    rest=${rest#*"${BASH_REMATCH[0]}"}
                done
                if [[ -z $methods && $args =~ $re_api_body ]]; then merge=yes; fi
            fi
            if [[ $args =~ $re_gh_api && $args =~ $re_gql_merge ]]; then merge=yes; fi
            shopt -u nocasematch
            if [[ -n $merge ]]; then
                refuse 'merge through scripts/merge-pr.sh <n> (--admin for the owner'"'"'s own PR), only when your human says so: it checks CodeRabbit'"'"'s review and threads first (AGENTS.md, "Reviews").'
            fi
            shopt -s nocasematch
            if [[ $args =~ $re_gh_writer && $args =~ $re_resolve ]]; then
                refuse 'CodeRabbit resolves its own threads once convinced, and never approves: answer the finding in its thread (scripts/review-threads.sh <n> --reply <id> .scratch/reply.md), or ask your human (AGENTS.md, "Reviews").'
            fi
            shopt -u nocasematch
            ;;
        git)
            [[ $args =~ $re_git ]] || continue
            sub=${BASH_REMATCH[4]}
            # Quotes and the end of a ( … ) group don't hide a word: "main", -f).
            rest=${BASH_REMATCH[5]//[\"\'\)]/}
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
                log | show | diff | fetch | ls-tree | ls-remote | cat-file | rev-parse | rev-list | blame | grep | status | commit) ;;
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
