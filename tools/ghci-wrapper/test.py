#!/usr/bin/env python3
"""Exercise only task-owned subprocesses and the real GHCi without booting Tidal."""
import fcntl
import json
import os
from pathlib import Path
import select
import shlex
import signal
import socket
import subprocess as sp
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parent
REAL = Path(os.environ.get("TEST_REAL_GHCI", Path.home() / ".ghcup/bin/ghci"))
PKG = Path(os.environ.get("TEST_REAL_GHC_PKG", Path.home() / ".ghcup/bin/ghc-pkg"))
BUILD = HERE / "build"
FIXTURE = HERE / "fixture.py"


def wait_until(predicate, timeout=5):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return
        time.sleep(0.01)
    raise AssertionError("timed out waiting for fixture state")


def absent(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return True
    return False


class WrapperTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory(prefix="ghci wrapper tests ")
        cls.root = Path(cls.temp.name).resolve()
        cls.wrapper = cls.root / "ghci"
        sp.run(["clang", "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
                f'-DREAL_GHCI="{FIXTURE}"', str(HERE / "ghci.c"),
                "-o", str(cls.wrapper)], check=True)
        cls.wait_fault = cls.root / "wait-fault.dylib"
        sp.run(["clang", "-Wall", "-Wextra", "-Werror", "-dynamiclib",
                str(HERE / "wait-fault.c"), "-o", str(cls.wait_fault)], check=True)
        sp.run([str(HERE / "build.sh"), str(REAL), str(PKG)], check=True)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def launch(self, mode, *args, shell=False, **kwargs):
        marker = self.root / f"ready-{time.monotonic_ns()}.json"
        env = dict(os.environ, FIXTURE_READY=str(marker), **kwargs.pop("extra_env", {}))
        command = [str(self.wrapper), mode, *args]
        if shell:
            command = shlex.join(command) + "; :"
        child = sp.Popen(command, shell=shell, stdin=sp.PIPE, stdout=sp.PIPE,
                         stderr=sp.PIPE, env=env, **kwargs)
        try:
            wait_until(lambda: marker.exists() and marker.stat().st_size > 0)
            data = json.loads(marker.read_text())
        except BaseException:
            self.cleanup_child(child)
            raise
        self.addCleanup(self.assert_child_gone, data["pid"])
        self.addCleanup(self.cleanup_child, child)
        return child, data

    def cleanup_child(self, child):
        if child.poll() is None:
            child.terminate()
            child.communicate(timeout=6)
        for stream in (child.stdin, child.stdout, child.stderr):
            if stream and not stream.closed:
                stream.close()

    def assert_child_gone(self, pid):
        wait_until(lambda: absent(pid), 5)

    def test_context_binary_and_status(self):
        child, _ = self.launch("context", "a b", 'quote"here', cwd=self.root,
                               extra_env={"FIXTURE_VALUE": "value"})
        out, err = child.communicate(timeout=5)
        self.assertEqual((child.returncode, err), (0, b""))
        self.assertEqual(json.loads(out), {"args": ["a b", 'quote"here'],
                                          "cwd": str(self.root),
                                          "env": "value"})
        data = bytes(range(256)) * 8192
        child, _ = self.launch("echo")
        out, err = child.communicate(data, timeout=10)
        self.assertEqual((child.returncode, out, err), (0, data, data[::-1]))
        for code in (0, 37):
            result = sp.run([str(self.wrapper), "exit", str(code)], input=b"",
                            capture_output=True, timeout=5)
            self.assertEqual(result.returncode, code)
        result = sp.run([str(self.wrapper), "self-signal"], input=b"",
                        capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 128 + signal.SIGTERM)

    def test_finite_eof_and_normal_quit(self):
        child, _ = self.launch("finite")
        start = time.monotonic()
        out, err = child.communicate(b"browse-like\n", timeout=10)
        self.assertGreaterEqual(time.monotonic() - start, 5)
        self.assertEqual((child.returncode, out, err),
                         (0, b"browse-like\n", b"finite-error\n"))
        child, _ = self.launch("normal-eof")
        out, err = child.communicate(timeout=5)
        self.assertEqual((child.returncode, out, err), (0, b"eof\n", b""))

    def test_term_stubborn_child_and_independent_owner(self):
        independent, independent_id = self.launch("stubborn")
        child, owned = self.launch("stubborn")
        start = time.monotonic()
        child.terminate()
        child.terminate()
        child.communicate(timeout=5)
        self.assertEqual(child.returncode, 143)
        duration = time.monotonic() - start
        # The stubborn fixture ignores TERM and EOF; it must survive both
        # grace intervals before the owned-child KILL and confirmed reap.
        self.assertGreaterEqual(duration, 1.65)
        self.assertLess(duration, 5)
        print(f"stubborn child shutdown and reap: {duration:.3f}s", flush=True)
        self.assertTrue(absent(owned["pid"]))
        self.assertFalse(absent(independent_id["pid"]))
        self.assertIsNone(independent.poll())
        independent.terminate()
        independent.communicate(timeout=5)

    def test_single_reader_then_dual_reader_loss(self):
        child, owned = self.launch("stubborn")
        child.stdout.close()
        time.sleep(0.4)
        self.assertIsNone(child.poll())
        child.stderr.close()
        start = time.monotonic()
        self.assertEqual(child.wait(timeout=5), 125)
        self.assertLess(time.monotonic() - start, 5)
        self.assertTrue(absent(owned["pid"]))

    def test_single_reader_preserves_other_and_finite_eof(self):
        child, _ = self.launch("finite")
        child.stdout.close()
        child.stdin.write(b"input")
        child.stdin.close()
        self.assertEqual(child.wait(timeout=10), 0)
        self.assertEqual(child.stderr.read(), b"finite-error\n")

    def test_stalled_output_readers_and_term(self):
        child, owned = self.launch("both-outputs")
        time.sleep(0.3)
        start = time.monotonic()
        child.terminate()
        self.assertEqual(child.wait(timeout=5), 143)
        self.assertLess(time.monotonic() - start, 5)
        self.assertTrue(absent(owned["pid"]))

    def test_shell_only_term(self):
        shell, owned = self.launch("stubborn", shell=True)
        self.assertNotEqual(shell.pid, owned["wrapper"])
        shell.terminate()
        shell.wait(timeout=5)
        self.assert_child_gone(owned["pid"])
        self.assert_child_gone(owned["wrapper"])

    def test_child_closes_stdin_while_live(self):
        child, owned = self.launch("close-stdin")
        # No caller writes yet: EVFILT_WRITE EOF on the child input pipe
        # must itself cause the wrapper to release its upstream input.
        poller = select.poll()
        poller.register(child.stdin.fileno(), select.POLLERR | select.POLLHUP)
        self.assertTrue(poller.poll(1000), "upstream input stayed open")
        self.assertIsNone(child.poll())
        self.assertFalse(absent(owned["pid"]))
        with self.assertRaises(BrokenPipeError):
            os.write(child.stdin.fileno(), b"cannot be delivered")
        self.assertEqual(child.wait(timeout=5), 23)
        self.assertEqual(child.stdout.read(), b"stdin-closed\nstill-live\n")
        self.assertEqual(child.stderr.read(), b"independent-error\n")

    def test_shared_stream_flags_restored(self):
        # A caller may deliberately share one open-file description across
        # its streams. Releasing fd 0 must not turn live output blocking.
        peer, endpoint = socket.socketpair()
        with peer, endpoint:
            original = fcntl.fcntl(endpoint, fcntl.F_GETFL)
            child = sp.Popen([str(self.wrapper), "close-stdin"], stdin=endpoint,
                             stdout=endpoint, stderr=endpoint)
            self.addCleanup(self.cleanup_child, child)
            peer.settimeout(3)
            output = b""
            while b"stdin-closed\n" not in output:
                output += peer.recv(4096)
            self.assertIsNone(child.poll())
            self.assertTrue(fcntl.fcntl(endpoint, fcntl.F_GETFL) & os.O_NONBLOCK)
            self.assertEqual(child.wait(timeout=5), 23)
            # Darwin can additionally report internal file-written flags
            # after I/O. Only user-visible access/nonblocking flags matter.
            mask = os.O_ACCMODE | os.O_NONBLOCK
            self.assertEqual(fcntl.fcntl(endpoint, fcntl.F_GETFL) & mask, original & mask)
            endpoint.close()
            while True:
                data = peer.recv(4096)
                if not data:
                    break
                output += data
            self.assertIn(b"still-live\n", output)
            self.assertIn(b"independent-error\n", output)

    def test_loss_during_finite_work(self):
        child, owned = self.launch("finite")
        child.stdin.write(b"data")
        child.stdin.close()
        child.stdout.close()
        child.stderr.close()
        start = time.monotonic()
        self.assertEqual(child.wait(timeout=5), 125)
        self.assertLess(time.monotonic() - start, 5)
        self.assertTrue(absent(owned["pid"]))

    def test_ignored_sigchld_and_exit_race(self):
        def ignore_sigchld():
            signal.signal(signal.SIGCHLD, signal.SIG_IGN)
        result = sp.run([str(self.wrapper), "exit", "42"], input=b"",
                        capture_output=True, preexec_fn=ignore_sigchld, timeout=5)
        self.assertEqual(result.returncode, 42)
        for _ in range(10):
            child = sp.Popen([str(self.wrapper), "exit", "0"], stdin=sp.PIPE,
                             stdout=sp.PIPE, stderr=sp.PIPE)
            child.terminate()
            child.communicate(timeout=5)
            self.assertIn(child.returncode, (0, 143, -signal.SIGTERM))

    def test_retained_writer_and_slow_connected_reader(self):
        holder_marker = self.root / "holder"
        child, _ = self.launch("retained-writer",
                               extra_env={"HOLDER_READY": str(holder_marker)})
        start = time.monotonic()
        out, err = child.communicate(timeout=5)
        self.assertEqual((child.returncode, out, err), (0, b"direct-result", b""))
        self.assertLess(time.monotonic() - start, 1)
        holder = int(holder_marker.read_text())
        self.assertFalse(absent(holder))
        self.assert_child_gone(holder)  # naturally exits, no descendant signal

        child, owned = self.launch("small-output")
        self.assert_child_gone(owned["pid"])
        # Direct child is reaped, but a connected slow consumer is legitimate.
        time.sleep(2.5)
        out, err = child.communicate(timeout=5)
        self.assertEqual((child.returncode, out, err), (0, b"x" * 32768, b""))

    def test_wait_faults(self):
        for fault, expected in (("eintr", 42), ("echild", 125)):
            with self.subTest(fault=fault):
                env = dict(os.environ, WAIT_FAULT=fault,
                           DYLD_INSERT_LIBRARIES=str(self.wait_fault))
                result = sp.run([str(self.wrapper), "exit", "42"], env=env,
                                input=b"", capture_output=True, timeout=5)
                self.assertEqual(result.returncode, expected)
                if fault == "eintr":
                    self.assertIn(b"INJECTED EINTR", result.stderr)
                if fault == "echild":
                    self.assertIn(b"failed to confirm owned child exit", result.stderr)
                    self.assertNotIn(b"INVALID SIGNAL", result.stderr)

    def test_ownership_loss_during_grace(self):
        child, owned = self.launch("normal-eof", extra_env={
            "WAIT_FAULT": "echild", "DYLD_INSERT_LIBRARIES": str(self.wait_fault),
        })
        # Keep sender open. Child only receives EOF from wrapper's TERM
        # grace path; the test interposer reaps before reporting ECHILD.
        child.terminate()
        self.assertEqual(child.wait(timeout=5), 125)
        error = child.stderr.read()
        self.assertIn(b"failed to confirm owned child exit", error)
        self.assertNotIn(b"INVALID SIGNAL", error)
        self.assertTrue(absent(owned["pid"]))

    def test_unexpected_stream_write_failure(self):
        for fault in ("enospc", "zero"):
            with self.subTest(fault=fault):
                child, owned = self.launch("write-then-idle", extra_env={
                    "WRITE_FAULT": fault, "FAULT_EXE": str(self.wrapper),
                    "DYLD_INSERT_LIBRARIES": str(self.wait_fault),
                })
                start = time.monotonic()
                # Both output peers remain connected. Permanent output
                # write failure is not independent owner-loss evidence.
                out, err = child.communicate(timeout=5)
                self.assertEqual((child.returncode, out), (125, b""))
                self.assertIn(b"stream write failed", err)
                self.assertLess(time.monotonic() - start, 5)
                self.assertTrue(absent(owned["pid"]))

    def test_startup_failure_diagnostics(self):
        def close_stdin():
            os.close(0)
        result = sp.run([str(self.wrapper), "exit", "42"], input=b"",
                        capture_output=True, timeout=5, preexec_fn=close_stdin)
        self.assertEqual(result.returncode, 125)
        self.assertIn(b"cannot inspect inherited standard streams", result.stderr)
        for fault, status, message in (
            ("signals", 125, b"cannot configure supervisor signals"),
            ("kqueue", 125, b"cannot create event monitor"),
            ("pipe", 125, b"cannot create child pipes"),
            ("child-setup", 126, b"cannot connect child standard streams"),
        ):
            with self.subTest(fault=fault):
                marker = self.root / ("startup-" + fault)
                env = dict(os.environ, STARTUP_FAULT=fault, FAULT_EXE=str(self.wrapper),
                           FIXTURE_READY=str(marker),
                           DYLD_INSERT_LIBRARIES=str(self.wait_fault))
                result = sp.run([str(self.wrapper), "exit", "42"], input=b"",
                                env=env, capture_output=True, timeout=5)
                self.assertEqual(result.returncode, status)
                self.assertIn(message, result.stderr)
                self.assertFalse(marker.exists())

    def test_regular_redirect_and_exec_failure(self):
        data = self.root / "redirect-input"
        output = self.root / "redirect-output"
        error = self.root / "redirect-error"
        data.write_bytes(b"abc")
        with data.open("rb") as source, output.open("wb") as out, error.open("wb") as err:
            result = sp.run([str(self.wrapper), "echo"], stdin=source, stdout=out,
                            stderr=err, timeout=5)
        self.assertEqual((result.returncode, output.read_bytes(), error.read_bytes()),
                         (0, b"abc", b"cba"))
        invalid = self.root / "invalid-executable"
        invalid.write_text("invalid executable format")
        invalid.chmod(0o700)
        bad_wrapper = self.root / "bad-wrapper"
        sp.run(["clang", "-std=c11", "-O2", "-Wall", "-Wextra", "-Werror",
                f'-DREAL_GHCI="{invalid}"', str(HERE / "ghci.c"),
                "-o", str(bad_wrapper)], check=True)
        result = sp.run([str(bad_wrapper)], input=b"", capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 126)
        self.assertIn(b"real GHCi exec failed", result.stderr)
        invalid.unlink()
        result = sp.run([str(bad_wrapper)], input=b"", capture_output=True, timeout=5)
        self.assertEqual(result.returncode, 125)
        self.assertIn(b"invalid or recursive", result.stderr)

    def test_real_ghci_and_ghc_pkg(self):
        cases = [
            (["-ignore-dot-ghci"], b":quit\n"),
            (["-ignore-dot-ghci"], b"putStrLn \"hello\"\n"),
            (["-ignore-dot-ghci"], b":browse Sound.Tidal.Context\n:browse Sound.Tidal.Boot\n"),
            (["-ignore-dot-ghci", "-this-flag-is-invalid"], b""),
        ]
        for args, data in cases:
            with self.subTest(args=args, data=data[:20]):
                direct = sp.run([str(REAL), *args], input=data, capture_output=True,
                                cwd=self.root, timeout=30)
                wrapped = sp.run([str(BUILD / "ghci"), *args], input=data,
                                 capture_output=True, cwd=self.root, timeout=30)
                self.assertEqual((wrapped.returncode, wrapped.stdout, wrapped.stderr),
                                 (direct.returncode, direct.stdout, direct.stderr))
                if b":browse" in data:
                    self.assertGreater(len(wrapped.stdout), 1000)
                    self.assertEqual(wrapped.returncode, 0)
        direct = sp.run([str(PKG), "field", "tidal", "data-dir"], capture_output=True)
        wrapped = sp.run([str(BUILD / "ghc-pkg"), "field", "tidal", "data-dir"],
                         capture_output=True)
        self.assertEqual((wrapped.returncode, wrapped.stdout, wrapped.stderr),
                         (direct.returncode, direct.stdout, direct.stderr))


if __name__ == "__main__":
    unittest.main(verbosity=2)
