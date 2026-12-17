ZDOTDIR=$ST_ZDOTDIR
[[ $HISTFILE == $ST_HERE/* ]] && HISTFILE=$ZDOTDIR/.zsh_history   # /etc/zshrc pointed it here
[[ -f $ZDOTDIR/.zshrc ]] && source $ZDOTDIR/.zshrc
function claude { "$ST_SHIM/st-claude" "$@" }
# From here on it's an ordinary shell: .zlogin, and any zsh started inside, use the user's own files.
[[ $ZDOTDIR == $HOME ]] && unset ZDOTDIR
unset ST_HERE ST_ZDOTDIR
