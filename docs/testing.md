# Rehearse the tagged release candidate on macOS

For normal use follow the [main installation](../README.md). This separate Bash rehearsal checks the RC1 archive at `b89a779`. It does not include Auto-Start, unquoted numeric lengths or repeated duration recalculation. For source tests see [Development](https://github.com/kasparsj/pulsar-tidal-clock/blob/main/DEVELOPMENT.md).

[Download Clock and SHA256SUMS](https://github.com/kasparsj/pulsar-tidal-clock/releases/tag/v0.2.0-rc.1) · [GPL-3.0-only](../LICENSE) · [Notices](../NOTICE.md)

Tested on macOS arm64 with Pulsar 1.133.1, tidalcycles 4.3.0 (default GHCi interpreter), GHCi 9.6.7 and Tidal 1.10.1. The editor integration uses internal APIs. [Changes](../CHANGELOG.md)

## Prepare a disposable profile

Download both files into one directory. Start a fresh Bash shell there with Pulsar in Applications, tidalcycles already installed, and `ghci` and `ghc-pkg` on PATH. Check the GHC environment path below against your installation. The script verifies the archive, copies tidalcycles, extracts Clock and wraps GHCi to ignore startup files. It launches a separate editor using temporary settings and IPC. Keep the shell open.

```bash
set -eu
grep '  pulsar-tidal-clock-0\.2\.0-rc\.1\.tgz$' SHA256SUMS | shasum -a 256 -c -
profile=$(mktemp -d "${TMPDIR:-/tmp}/clock.XXXXXXXX")
packages="$profile/.pulsar/packages"
clock="$packages/pulsar-tidal-clock"
mkdir -p "$clock"
cp -R "$HOME/.pulsar/packages/tidalcycles" "$packages/"
tar -xzf pulsar-tidal-clock-0.2.0-rc.1.tgz --strip-components 1 -C "$clock"
mkdir "$profile/bin"
printf '#!/bin/bash\nexec %q -ignore-dot-ghci "$@"\n' "$(command -v ghci)" > "$profile/bin/ghci"
chmod 700 "$profile/bin/ghci"
ln -s "$(command -v ghc-pkg)" "$profile/bin/ghc-pkg"
echo "$profile/bin/ghci"
echo "$clock/docs/Silent.hs"
export GHC_ENVIRONMENT="${GHC_ENVIRONMENT:-$HOME/.ghc/aarch64-darwin-9.6.7/environments/default}"
isolated() {
  HOME="$profile" TMPDIR="$profile/" ATOM_HOME="$profile/.pulsar" PULSAR_HOME="$profile/.pulsar" \
    TIDAL_PULSAR_CLOCK_DIR="$profile/ipc" /Applications/Pulsar.app/Contents/MacOS/Pulsar \
    --user-data-dir="$profile/data" --new-window
}
isolated
```

## Check the dashboard

Before booting, confirm the disposable config, disable SuperDirt autostart, OSC evaluation and event highlighting, and record both old tidalcycles paths. Set GHCi Path and Boot Tidal Path to the two absolute paths printed above, respectively. Restart with `isolated` in the same shell. Boot once from a `.tidal` file. The bundled standalone script creates only a silent `tidal` stream, without Link or targets. The standalone tidal-listener interpreter is unsupported.

Wait for `TEST_STREAM_READY`, choose **Packages → Tidal Clock → Start Clock**, then **Toggle Dashboard**. Check for BPM and advancing cycles. Silent tests cannot verify audio continuity, latency, tails or peer sync.

**With optional [Timeline 0.2.0-rc.1](https://github.com/kasparsj/pulsar-tidal-timeline/blob/v0.2.0-rc.1/docs/installation.md):** follow its isolated installation guide for both archives. Select its generated Silent pair instead of this standalone script. Start Clock manually. Timeline observes only; Clock owns transport commands. Combined testing was silent only. Earlier listening covered standalone Timeline only. Phase 6 timing remained inconclusive; R1's standalone Timeline check saw 6/17 late packets at seven beats per cycle and 0.32 s latency. No live clearance.

## Upgrade or remove

Stop Clock, quit the test interpreter, restore both standalone paths (for Timeline use its Restore Boot and Remove Setup), then quit the isolated editor. Move the package outside `packages`. For upgrade, extract into a fresh directory and repeat setup. Keep the previous copy for rollback. Discard only the dedicated profile after verifying restoration. Exit the Bash shell to clear the temporary environment.
