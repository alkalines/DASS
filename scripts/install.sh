#!/bin/sh
# DASS one-command installer bootstrap (Linux).
#
# Run it with either of:
#   curl -fsSL https://raw.githubusercontent.com/alkalines/DASS/main/scripts/install.sh | sh
#   sh scripts/install.sh            (from a local checkout)
#
# Cautious alternative: download this file first, read it, and only then run
# it (for example: curl -fsSL <url> -o install.sh && less install.sh &&
# sh install.sh). A local checkout run behaves the same way.
#
# What this bootstrap does, before any build starts:
#   1. Checks Bun (>= 1.3.0), Git, and Node (>= 22). It never installs them.
#   2. Clones https://github.com/alkalines/DASS.git into the install
#      directory when absent, or fast-forwards an existing clean checkout
#      of the selected branch (default `main`; --branch <name>) (fetch +
#      pull --ff-only + submodule refresh), so re-running
#      this command updates the installed checkout — and this installer —
#      itself. A directory that cannot be updated safely is left untouched.
#   3. Hands off to `bun <checkout>/scripts/install.mjs` from the updated
#      checkout, which builds DASS through the pinned adapter and configures
#      Equibop. Pass --no-update to build the existing checkout as-is.
#
# When this file is run from a local file (not piped), the update above may
# replace it mid-run, so it re-executes the updated copy exactly once before
# handing off. When piped forms need arguments, pass them after `--`, as in
# `curl -fsSL <url> | sh -s -- --dry-run`.
#
# Windows users: use scripts/install.ps1 with PowerShell instead.

set -eu

REPOSITORY_URL="https://github.com/alkalines/DASS.git"
MINIMUM_BUN_VERSION="1.3.0"
TESTED_BUN_VERSION="1.4.5"
MINIMUM_NODE_MAJOR="22"

fail() {
    printf 'install.sh: %s\n' "$*" >&2
    exit 1
}

usage() {
    cat <<'EOF'
Usage: install.sh [options]        (or: curl -fsSL <url> | sh -s -- [options])

Standalone bootstrap for the DASS one-command installer (Linux). It checks
prerequisites, clones or updates the repository, then runs the installer
from that checkout. It never installs Bun, Git, or Node for you.

Options:
  --dir <path>       Checkout directory (default: ~/Documents/alkalines-DASS;
                     env DASS_INSTALL_DIR overrides the default)
  --target=<value>   auto | equibop | discord-desktop (default: equibop on
                     Linux; env DASS_INSTALL_TARGET). Forwarded to install.mjs.
  --branch <name>    Branch to clone/update (default: main; env
                     DASS_INSTALL_BRANCH).
  --no-update        Do not fetch/pull; build the existing checkout as-is.
                     Requires an existing checkout.
  --dry-run          Print the resolved plan and change nothing on disk.
  --help             Show this text.

Cautious alternative: download and inspect this script before running it.
Re-running the one-command form updates the installed checkout itself
(unless --no-update is passed).
EOF
}

# `sh -s -- <args>` (piped form) leaves a leading -- in "$@" on some shells.
if [ "${1:-}" = "--" ]; then
    shift
fi

INSTALL_DIR_FLAG=""
TARGET_FLAG=""
BRANCH_FLAG=""
NO_UPDATE=0
DRY_RUN=0
EXPECT_VALUE_FOR=""

for argument in "$@"; do
    if [ -n "$EXPECT_VALUE_FOR" ]; then
        case "$EXPECT_VALUE_FOR" in
            --dir) INSTALL_DIR_FLAG="$argument" ;;
            --target) TARGET_FLAG="$argument" ;;
            --branch) BRANCH_FLAG="$argument" ;;
        esac
        EXPECT_VALUE_FOR=""
        continue
    fi
    case "$argument" in
        --dir) EXPECT_VALUE_FOR="--dir" ;;
        --dir=*) INSTALL_DIR_FLAG="${argument#--dir=}" ;;
        --target) EXPECT_VALUE_FOR="--target" ;;
        --target=*) TARGET_FLAG="${argument#--target=}" ;;
        --branch) EXPECT_VALUE_FOR="--branch" ;;
        --branch=*) BRANCH_FLAG="${argument#--branch=}" ;;
        --update)
            printf 'install.sh: --update is implied by the one-command entrypoint; use --no-update to opt out.\n' >&2
            ;;
        --no-update) NO_UPDATE=1 ;;
        --dry-run) DRY_RUN=1 ;;
        --help|-h) usage; exit 0 ;;
        *) fail "unknown argument: $argument (see --help)" ;;
    esac
done
[ -z "$EXPECT_VALUE_FOR" ] || fail "$EXPECT_VALUE_FOR requires a value"

case "$(uname -s)" in
    Linux) ;;
    Darwin) fail "macOS is not supported by the DASS one-command installer. Supported platforms: Linux (Equibop) and Windows (Discord Desktop, via install.ps1 in PowerShell)." ;;
    *) fail "unsupported platform: $(uname -s). Supported platforms: Linux (Equibop) and Windows (Discord Desktop, via install.ps1 in PowerShell)." ;;
esac

# --- Prerequisites (before any clone, update, or build) --------------------

if ! command -v bun >/dev/null 2>&1; then
    echo "Warning: Bun was not found on PATH." >&2
    echo "DASS requires Bun >= $MINIMUM_BUN_VERSION (tested with $TESTED_BUN_VERSION). This installer will not install Bun automatically." >&2
    echo "Install Bun with: curl -fsSL https://bun.sh/install | bash" >&2
    echo "(On Linux you also need the unzip package, e.g. sudo apt install unzip. See https://bun.sh/docs/installation)" >&2
    exit 1
fi
BUN_VERSION="$(bun --version)"
BUN_MAJOR="$(printf '%s' "$BUN_VERSION" | cut -d. -f1)"
BUN_MINOR="$(printf '%s' "$BUN_VERSION" | cut -d. -f2)"
case "$BUN_MAJOR" in ''|*[!0-9]*) BUN_MAJOR=0 ;; esac
case "$BUN_MINOR" in ''|*[!0-9]*) BUN_MINOR=0 ;; esac
if [ "$BUN_MAJOR" -lt 1 ] || { [ "$BUN_MAJOR" -eq 1 ] && [ "$BUN_MINOR" -lt 3 ]; }; then
    echo "Warning: Bun $BUN_VERSION is too old; DASS requires Bun >= $MINIMUM_BUN_VERSION (tested with $TESTED_BUN_VERSION)." >&2
    echo "Install Bun with: curl -fsSL https://bun.sh/install | bash" >&2
    echo "(On Linux you also need the unzip package, e.g. sudo apt install unzip. See https://bun.sh/docs/installation)" >&2
    exit 1
fi
printf 'Bun %s found (>= %s).\n' "$BUN_VERSION" "$MINIMUM_BUN_VERSION"

if ! command -v git >/dev/null 2>&1; then
    echo "Warning: Git was not found on PATH." >&2
    echo "DASS requires Git to clone or update the repository and its pinned submodules. This installer will not install Git automatically." >&2
    echo "Install Git with your distribution's package manager (for example sudo apt install git or sudo dnf install git), or from https://git-scm.com/download/linux" >&2
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Warning: Node.js was not found on PATH." >&2
    echo "The DASS build adapter requires Node >= $MINIMUM_NODE_MAJOR. This installer will not install Node automatically." >&2
    echo "Install Node.js $MINIMUM_NODE_MAJOR or newer from https://nodejs.org/en/download or with your distribution's package manager." >&2
    exit 1
fi
NODE_VERSION="$(node --version)"
NODE_MAJOR="$(printf '%s' "$NODE_VERSION" | sed 's/^v//' | cut -d. -f1)"
case "$NODE_MAJOR" in ''|*[!0-9]*) NODE_MAJOR=0 ;; esac
if [ "$NODE_MAJOR" -lt "$MINIMUM_NODE_MAJOR" ]; then
    echo "Warning: Node $NODE_VERSION is too old; the DASS build adapter requires Node >= $MINIMUM_NODE_MAJOR." >&2
    echo "Install Node.js $MINIMUM_NODE_MAJOR or newer from https://nodejs.org/en/download or with your distribution's package manager." >&2
    exit 1
fi
printf 'Node %s and Git found.\n' "$NODE_VERSION"

# --- Install directory ------------------------------------------------------

if [ -n "$INSTALL_DIR_FLAG" ]; then
    INSTALL_DIR="$INSTALL_DIR_FLAG"
elif [ -n "${DASS_INSTALL_DIR:-}" ]; then
    INSTALL_DIR="$DASS_INSTALL_DIR"
else
    [ -n "${HOME:-}" ] || fail "HOME is not set; pass --dir <path> explicitly."
    INSTALL_DIR="$HOME/Documents/alkalines-DASS"
fi
case "$INSTALL_DIR" in
    "~") INSTALL_DIR="${HOME:-}" ;;
    "~/"*) INSTALL_DIR="${HOME:-}/${INSTALL_DIR#~/}" ;;
esac
case "$INSTALL_DIR" in
    /*) ;;
    *) INSTALL_DIR="$PWD/$INSTALL_DIR" ;;
esac
printf 'Install directory: %s\n' "$INSTALL_DIR"

if [ -n "$BRANCH_FLAG" ]; then
    BRANCH="$BRANCH_FLAG"
elif [ -n "${DASS_INSTALL_BRANCH:-}" ]; then
    BRANCH="$DASS_INSTALL_BRANCH"
else
    BRANCH="main"
fi
case "$BRANCH" in
    ''|-|-*|*..*|*//*|*/|*.)
        fail "invalid branch name: $BRANCH (expected a plain name such as main or dev)"
        ;;
    *[!A-Za-z0-9._/-]*)
        fail "invalid branch name: $BRANCH (expected a plain name such as main or dev)"
        ;;
esac
printf 'Branch: %s\n' "$BRANCH"

# --- Checkout classification (mirrors scripts/install.mjs) ------------------

CLASSIFY_ACTION=""
CLASSIFY_REASON=""
CHECKOUT_REVISION=""

is_dass_remote() {
    case "$1" in
        https://github.com/alkalines/DASS|https://github.com/alkalines/DASS.git|\
        git@github.com:alkalines/DASS|git@github.com:alkalines/DASS.git|\
        ssh://git@github.com/alkalines/DASS|ssh://git@github.com/alkalines/DASS.git)
            return 0 ;;
        *) return 1 ;;
    esac
}

classify_checkout() {
    CLASSIFY_ACTION=""
    CLASSIFY_REASON=""
    CHECKOUT_REVISION=""
    if [ ! -e "$INSTALL_DIR" ]; then
        if [ "$NO_UPDATE" -eq 1 ]; then
            CLASSIFY_ACTION="refuse"
            CLASSIFY_REASON="the install directory does not exist and --no-update requires an existing checkout"
        else
            CLASSIFY_ACTION="clone"
            CLASSIFY_REASON="install directory does not exist yet"
        fi
        return
    fi
    TOP_LEVEL="$(git -C "$INSTALL_DIR" rev-parse --show-toplevel 2>/dev/null || true)"
    if [ -z "$TOP_LEVEL" ]; then
        CLASSIFY_ACTION="refuse"
        CLASSIFY_REASON="the install directory is not the root of a git checkout"
        return
    fi
    DIR_PHYSICAL="$(cd "$INSTALL_DIR" 2>/dev/null && pwd -P || true)"
    TOP_PHYSICAL="$(cd "$TOP_LEVEL" 2>/dev/null && pwd -P || true)"
    if [ "$DIR_PHYSICAL" != "$TOP_PHYSICAL" ]; then
        CLASSIFY_ACTION="refuse"
        CLASSIFY_REASON="the install directory is not the root of a git checkout"
        return
    fi
    REMOTE_URL="$(git -C "$INSTALL_DIR" config --get remote.origin.url 2>/dev/null || true)"
    if ! is_dass_remote "$REMOTE_URL"; then
        CLASSIFY_ACTION="refuse"
        CLASSIFY_REASON="the origin remote is \"${REMOTE_URL:-unset}\" instead of alkalines/DASS"
        return
    fi
    CHECKOUT_REVISION="$(git -C "$INSTALL_DIR" rev-parse HEAD 2>/dev/null || true)"
    if [ "$NO_UPDATE" -eq 1 ]; then
        CLASSIFY_ACTION="use-as-is"
        CLASSIFY_REASON="using the existing checkout as-is (--no-update)"
        return
    fi
    BRANCH_NAME="$(git -C "$INSTALL_DIR" branch --show-current 2>/dev/null || true)"
    if [ "$BRANCH_NAME" != "$BRANCH" ]; then
        CLASSIFY_ACTION="refuse"
        if [ -n "$BRANCH_NAME" ]; then
            CLASSIFY_REASON="the checkout is on branch \"$BRANCH_NAME\" instead of $BRANCH"
        else
            CLASSIFY_REASON="the checkout is in detached HEAD state instead of $BRANCH"
        fi
        return
    fi
    if [ -n "$(git -C "$INSTALL_DIR" status --porcelain 2>/dev/null || true)" ]; then
        CLASSIFY_ACTION="refuse"
        CLASSIFY_REASON="the checkout has uncommitted changes"
        return
    fi
    if git -C "$INSTALL_DIR" rev-parse --verify --quiet "refs/remotes/origin/$BRANCH" >/dev/null 2>&1; then
        ORIGIN_BRANCH="$(git -C "$INSTALL_DIR" rev-parse "origin/$BRANCH" 2>/dev/null || true)"
        if [ "$CHECKOUT_REVISION" = "$ORIGIN_BRANCH" ]; then
            CLASSIFY_ACTION="current"
            CLASSIFY_REASON="checkout is already at the latest known origin/$BRANCH"
        elif git -C "$INSTALL_DIR" merge-base --is-ancestor "$CHECKOUT_REVISION" "origin/$BRANCH" 2>/dev/null; then
            CLASSIFY_ACTION="fast-forward"
            CLASSIFY_REASON="clean DASS checkout on $BRANCH is behind origin/$BRANCH"
        elif git -C "$INSTALL_DIR" merge-base --is-ancestor "origin/$BRANCH" "$CHECKOUT_REVISION" 2>/dev/null; then
            CLASSIFY_ACTION="current"
            CLASSIFY_REASON="local $BRANCH is ahead of origin/$BRANCH; there is nothing to fast-forward"
        else
            CLASSIFY_ACTION="refuse"
            CLASSIFY_REASON="local $BRANCH and origin/$BRANCH have diverged"
        fi
    else
        CLASSIFY_ACTION="update"
        CLASSIFY_REASON="relation to origin/$BRANCH is not known without fetching"
    fi
}

refuse_checkout() {
    fail "refusing to touch $INSTALL_DIR: $CLASSIFY_REASON. Resolve this, or re-run with --no-update to build the existing checkout as-is. Nothing was changed."
}

refresh_submodules() {
    git -C "$INSTALL_DIR" submodule update --init --recursive || fail "refreshing the pinned submodules failed."
}

classify_checkout

# --- Dry run: print the plan, change nothing --------------------------------

if [ "$DRY_RUN" -eq 1 ]; then
    printf '\nDry run — resolved plan (nothing on disk will be changed):\n'
    printf '  Prerequisites: Bun %s, Git present, Node %s.\n' "$BUN_VERSION" "$NODE_VERSION"
    case "$CLASSIFY_ACTION" in
        clone)
            printf '  Checkout: clone %s (%s) into %s, refresh submodules, then hand off to scripts/install.mjs from that checkout.\n' "$REPOSITORY_URL" "$BRANCH" "$INSTALL_DIR"
            ;;
        fast-forward)
            printf '  Checkout: fetch origin/main and fast-forward the clean checkout in %s (%s), refresh submodules, then hand off to scripts/install.mjs.\n' "$INSTALL_DIR" "$CLASSIFY_REASON"
            ;;
        current)
            printf '  Checkout: report %s current (%s at %s), refresh submodules, then hand off to scripts/install.mjs.\n' "$INSTALL_DIR" "$CLASSIFY_REASON" "${CHECKOUT_REVISION:-unknown revision}"
            ;;
        update)
            printf '  Checkout: fetch origin/main and fast-forward %s if behind (or report it current), refresh submodules, then hand off to scripts/install.mjs.\n' "$INSTALL_DIR"
            ;;
        use-as-is)
            printf '  Checkout: skip fetch/pull and build the existing checkout as-is (--no-update, revision %s).\n' "${CHECKOUT_REVISION:-unknown revision}"
            ;;
        refuse)
            printf '  Checkout: refuse (nothing would be changed): %s.\n' "$CLASSIFY_REASON"
            printf 'Dry run finished; no clone, fetch, pull, build, write, or inject was performed.\n'
            exit 1
            ;;
    esac
    printf 'Dry run finished; no clone, fetch, pull, build, write, or inject was performed.\n'
    exit 0
fi

# --- Clone or self-update ----------------------------------------------------

case "$CLASSIFY_ACTION" in
    clone)
        git clone --branch "$BRANCH" "$REPOSITORY_URL" "$INSTALL_DIR" || fail "cloning $REPOSITORY_URL ($BRANCH) into $INSTALL_DIR failed."
        refresh_submodules
        printf 'Cloned DASS into %s at revision %s.\n' "$INSTALL_DIR" "$(git -C "$INSTALL_DIR" rev-parse HEAD)"
        ;;
    use-as-is)
        printf 'Using the existing checkout as-is (--no-update) at revision %s.\n' "${CHECKOUT_REVISION:-unknown revision}"
        ;;
    current)
        refresh_submodules
        printf 'Checkout in %s is already up to date at revision %s.\n' "$INSTALL_DIR" "${CHECKOUT_REVISION:-unknown revision}"
        ;;
    fast-forward|update)
        PREVIOUS_REVISION="$CHECKOUT_REVISION"
        if ! git -C "$INSTALL_DIR" fetch origin "$BRANCH"; then
            fail "self-update failed: fetching the latest main did not succeed (for example, there is no network connection). Nothing was built. Re-run with --no-update to proceed with the existing checkout as-is."
        fi
        classify_checkout
        case "$CLASSIFY_ACTION" in
            current)
                refresh_submodules
                printf 'Checkout in %s is already up to date at revision %s.\n' "$INSTALL_DIR" "$(git -C "$INSTALL_DIR" rev-parse HEAD)"
                ;;
            fast-forward)
                git -C "$INSTALL_DIR" pull --ff-only origin "$BRANCH" || fail "fast-forwarding $INSTALL_DIR failed; local $BRANCH and origin/$BRANCH may have diverged. Nothing was merged. Resolve this, or re-run with --no-update to build the existing checkout as-is."
                refresh_submodules
                printf 'Updated %s: %s -> %s.\n' "$INSTALL_DIR" "$PREVIOUS_REVISION" "$(git -C "$INSTALL_DIR" rev-parse HEAD)"
                ;;
            refuse)
                refuse_checkout
                ;;
            *)
                fail "refusing to touch $INSTALL_DIR: $CLASSIFY_REASON. Nothing was changed."
                ;;
        esac
        ;;
    refuse)
        refuse_checkout
        ;;
    *)
        fail "internal error: unhandled checkout state \"$CLASSIFY_ACTION\"."
        ;;
esac

# --- Re-exec the updated entrypoint once (local-file form only) -------------

if [ -z "${DASS_INSTALL_REEXECUTED:-}" ] && [ -f "$0" ]; then
    case "$0" in
        -s|sh|bash|*/sh|*/bash) ;;
        *)
            if [ -f "$INSTALL_DIR/scripts/install.sh" ]; then
                DASS_INSTALL_REEXECUTED=1 exec sh "$INSTALL_DIR/scripts/install.sh" "$@"
            fi
            ;;
    esac
fi

# --- Hand off to the shared installer in the updated checkout ---------------

export DASS_INSTALL_BOOTSTRAPPED=1
exec bun "$INSTALL_DIR/scripts/install.mjs" "$@"
