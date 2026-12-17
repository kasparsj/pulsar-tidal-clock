#!/bin/sh
# Build a local pair against explicit executables, without installing anything.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ "$#" -ne 2 ]; then
    echo "Usage: $0 /absolute/path/to/real/ghci /absolute/path/to/real/ghc-pkg" >&2
    exit 2
fi
for argument in "$1" "$2"; do
    case "$argument" in
        /*) ;;
        *) echo "Use absolute tool paths." >&2; exit 2 ;;
    esac
done
ghci=$(realpath "$1")
pkg=$(realpath "$2")
output="$here/build"
for tool in "$ghci" "$pkg"; do
    if [ ! -f "$tool" ] || [ ! -x "$tool" ]; then
        echo "Not an executable tool: $tool" >&2
        exit 2
    fi
    case "$tool" in "$output"/*) echo "Recursive wrapper tool: $tool" >&2; exit 2 ;; esac
done
if [ "$ghci" = "$pkg" ]; then
    echo "Provide distinct, matching GHCi and ghc-pkg executables." >&2
    exit 2
fi
# Check the path before passing it as a C string literal.
case "$ghci" in
    *'
'*) echo "GHCi path cannot contain a newline." >&2; exit 2 ;;
esac
escaped=$(printf '%s' "$ghci" | sed 's/\\/\\\\/g; s/"/\\"/g')
if [ -L "$output" ]; then
    echo "Build directory must not be a symlink." >&2
    exit 2
fi
mkdir -p "$output"
if [ -L "$output/ghci" ] || { [ -e "$output/ghci" ] && [ ! -f "$output/ghci" ]; }; then
    echo "Refusing to overwrite an unexpected ghci target." >&2
    exit 2
fi
if [ -e "$output/ghci" ] && [ "$ghci" -ef "$output/ghci" ]; then
    echo "Real GHCi resolves to the wrapper." >&2
    exit 2
fi
if [ -e "$output/ghc-pkg" ] && [ ! -L "$output/ghc-pkg" ]; then
    echo "Refusing to overwrite an existing ghc-pkg file." >&2
    exit 2
fi
version=$("$ghci" --numeric-version)
pkg_version=$("$pkg" --version)
if [ "$pkg_version" != "GHC package manager version $version" ]; then
    echo "GHCi and ghc-pkg versions must match." >&2
    exit 2
fi
stage=$(mktemp -d "$output/.pair.XXXXXX")
trap 'rm -f "$stage/ghci" "$stage/ghc-pkg"; rmdir "$stage"' EXIT
clang -std=c11 -O2 -Wall -Wextra -Werror "-DREAL_GHCI=\"$escaped\"" "$here/ghci.c" -o "$stage/ghci"
ln -s "$pkg" "$stage/ghc-pkg"
mv -f "$stage/ghci" "$output/ghci"
mv -fh "$stage/ghc-pkg" "$output/ghc-pkg"
printf '%s\n' "$output"
