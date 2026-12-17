# Supervised GHCi for Pulsar (macOS)

This directory builds a small standalone supervisor for Pulsar TidalCycles' default interpreter. Each invocation launches one direct GHCi child, forwards stdin, stdout and stderr independently, and waits for that child. It needs the existing macOS C toolchain and an existing GHC installation. The local build includes the real matching `ghc-pkg` as a sibling symlink.

## Build and verify

From the repository root, using an existing GHCup toolchain:

```sh
tools/ghci-wrapper/build.sh "$HOME/.ghcup/bin/ghci" "$HOME/.ghcup/bin/ghc-pkg"
python3 tools/ghci-wrapper/test.py
ELECTRON_RUN_AS_NODE=1 /Applications/Pulsar.app/Contents/MacOS/Pulsar tools/ghci-wrapper/socket-test.js
```

The build prints the absolute directory containing `ghci` and `ghc-pkg`. Supply other absolute paths to the real executables if necessary. Set `TEST_REAL_GHCI` and `TEST_REAL_GHC_PKG` to those same paths when running the tests. The build directory is ignored by Git. Test scripts use the existing Python 3 and installed Pulsar executable. They use isolated subprocesses, plain GHCi and finite Tidal module browsing. They do not boot Tidal or start SuperDirt.

## Use after isolated verification and live acceptance authorization

Record the current TidalCycles interpreter and GHCi path settings. With TidalCycles using its default interpreter, enter the printed absolute build directory as the GHCi Path. Pulsar uses both sibling executables. Use the existing Boot, Eval and Reboot commands. A normal GHCi exit, autocomplete and package discovery should continue to work. Roll back by restoring the recorded settings. Build while no performance is in progress.

The wrapper uses the following shutdown behavior:

- Ordinary stdin EOF forwards all queued input and closes the child's stdin. Slow finite work such as autocomplete can finish naturally without a timeout. Native exit codes pass through, with a signal-derived code of 128 plus the signal number. If GHCi closes its input while remaining alive, the wrapper promptly releases the dedicated upstream input endpoint and continues forwarding both outputs.
- A caught TERM, HUP or INT, immediate parent exit, or confirmed closure of both output readers starts shutdown. The supervisor closes child stdin, waits 750 ms, sends TERM if the child still needs to exit, waits 1 second, and sends KILL if still necessary. It then waits up to 2 seconds to confirm the owned child's exit. A caught signal yields a signal-derived status; owner-loss or an unconfirmed exit yields status 125.
- Closure of one output reader discards only that stream while the other can continue. Unexpected stream I/O failures initiate bounded shutdown and yield status 125. Queues have fixed capacity and apply backpressure. Once the direct child is reaped, the supervisor drains the bytes already in the pipes and queues, so a descendant retaining a writer cannot extend the drain. A connected slow consumer can still drain normally. During explicit shutdown the drain is bounded.
- The supervisor only signals its directly launched, still-unreaped child. It has no persistent PID or port registry. It cannot stop unrelated Tidal sessions, arbitrary descendants, SuperDirt, or devices.

The wrapper is intended for Pulsar's piped default interpreter. It cannot detect owner loss when a surviving parent and inherited readers keep every connection alive, or recover from the wrapper itself receiving SIGKILL. A child in an uninterruptible kernel operation might resist bounded cleanup confirmation. Duplicate Boot can leave the old connection open, and immediate Reboot can race old and new GHCi launches. The wrapper does not serialize launches across windows, autocomplete, or unrelated Tidal processes.

The verified local machine has a pre-existing toolchain difference: native `ghc-pkg field tidal data-dir` reports Tidal 1.9.5 while GHCi's package environment loads Tidal 1.10.1. The wrapper preserves both tools' existing behavior. Compatibility of the installed default Tidal 1.9.5 boot file with the GHCi environment remains a live manual acceptance item.
