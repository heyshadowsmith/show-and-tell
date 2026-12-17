# The app's terminal starts zsh here (ZDOTDIR). Each file runs the user's own, then comes back.
ST_HERE=$ZDOTDIR
ZDOTDIR=${ST_ZDOTDIR:-$HOME}
[[ -f $ZDOTDIR/.zshenv ]] && source $ZDOTDIR/.zshenv
ST_ZDOTDIR=$ZDOTDIR   # their .zshenv may have moved it
ZDOTDIR=$ST_HERE
