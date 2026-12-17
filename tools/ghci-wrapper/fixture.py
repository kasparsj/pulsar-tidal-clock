#!/usr/bin/env python3
"""A directly exec'd, isolated test child. Never launches Tidal."""
import json
import os
import signal
import sys
import time

mode = sys.argv[1]
if mode == "stubborn":
    signal.signal(signal.SIGTERM, signal.SIG_IGN)
if mode == "self-signal":
    signal.signal(signal.SIGTERM, signal.SIG_DFL)
if "FIXTURE_READY" in os.environ:
    with open(os.environ["FIXTURE_READY"], "w") as marker:
        json.dump({"pid": os.getpid(), "wrapper": os.getppid()}, marker)
if mode == "echo":
    data = sys.stdin.buffer.read()
    sys.stdout.buffer.write(data)
    sys.stderr.buffer.write(data[::-1])
elif mode == "context":
    print(json.dumps({"args": sys.argv[2:], "cwd": os.getcwd(),
                      "env": os.environ["FIXTURE_VALUE"]}))
elif mode == "finite":
    data = sys.stdin.buffer.read()
    time.sleep(6)
    sys.stdout.buffer.write(data)
    sys.stderr.buffer.write(b"finite-error\n")
elif mode == "exit":
    sys.exit(int(sys.argv[2]))
elif mode == "self-signal":
    os.kill(os.getpid(), signal.SIGTERM)
elif mode == "stubborn":
    while True:
        time.sleep(0.1)
elif mode == "normal-eof":
    sys.stdin.buffer.read()
    print("eof")
elif mode == "close-stdin":
    os.close(0)
    os.write(1, b"stdin-closed\n")
    time.sleep(2)
    os.write(1, b"still-live\n")
    os.write(2, b"independent-error\n")
    sys.exit(23)
elif mode == "small-output":
    os.write(1, b"x" * 32768)
elif mode == "retained-writer":
    os.write(1, b"direct-result")
    holder = os.fork()
    if holder == 0:
        time.sleep(2)
        os._exit(0)
    with open(os.environ["HOLDER_READY"], "w") as marker:
        marker.write(str(holder))
elif mode == "write-then-idle":
    os.write(1, b"output")
    os.write(2, b"error-output")
    while True:
        time.sleep(0.1)
elif mode == "both-outputs":
    while True:
        os.write(1, b"x" * 32768)
        os.write(2, b"y" * 32768)
else:
    raise ValueError(mode)
