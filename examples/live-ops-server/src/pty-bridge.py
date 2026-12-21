"""Bridge stdin JSON commands to a PTY. Stdout carries length-prefixed raw bytes."""
import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import subprocess
import sys
import termios
import time

READY, OUTPUT, EXIT, ERROR = range(1, 5)
stopping = False


def frame(kind, data):
    sys.stdout.buffer.write(struct.pack("!BI", kind, len(data)) + data)
    sys.stdout.buffer.flush()


def resize(fd, cols, rows):
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def foreground(fd, leader):
    try:
        group = os.tcgetpgrp(fd)
        if group > 0 and group != os.getpgrp():
            return group
    except OSError:
        pass
    return leader


def send_group(group, signum):
    try:
        os.killpg(group, signum)
    except (ProcessLookupError, PermissionError):
        # macOS reports EPERM when the group contains only zombies.
        pass


def reap(pid):
    try:
        waited, status = os.waitpid(pid, os.WNOHANG)
        if waited:
            return exit_code(status)
    except ChildProcessError:
        pass


def exit_code(status):
    return os.WEXITSTATUS(status) if os.WIFEXITED(status) else -os.WTERMSIG(status)


def session_processes(leader):
    if sys.platform == "linux":
        pids = []
        for entry in os.scandir("/proc"):
            if not entry.name.isdecimal():
                continue
            try:
                with open(entry.path + "/stat", encoding="utf-8", errors="replace") as stat:
                    state, _, _, session, *_ = stat.read().rsplit(")", 1)[1].split()
                if state != "Z" and int(session) == leader:
                    pids.append(int(entry.name))
            except (FileNotFoundError, ProcessLookupError, PermissionError):
                pass
        return pids

    # Shell job control can put background commands in their own process groups.
    # getsid() avoids platform-specific ps session columns.
    try:
        listing = subprocess.check_output(
            ["/bin/ps", "-ax", "-o", "pid=,stat="], stderr=subprocess.DEVNULL, text=True, timeout=1
        )
    except (OSError, subprocess.SubprocessError):
        return []
    pids = []
    for line in listing.splitlines():
        pid_text, status = line.split()
        if status.startswith("Z"):
            continue
        pid = int(pid_text)
        try:
            if os.getsid(pid) == leader:
                pids.append(pid)
        except (ProcessLookupError, PermissionError):
            pass
    return pids


def cleanup(master, leader, status):
    group = foreground(master, leader)
    os.close(master)
    send_group(group, signal.SIGTERM)
    if group != leader:
        send_group(leader, signal.SIGTERM)
    deadline = time.monotonic() + 0.25
    signum = signal.SIGTERM
    while True:
        if status is None:
            status = reap(leader)
        pids = session_processes(leader)
        if not pids and status is not None:
            break
        if time.monotonic() >= deadline:
            signum = signal.SIGKILL
            send_group(group, signum)
            if group != leader:
                send_group(leader, signum)
        for pid in pids:
            try:
                os.kill(pid, signum)
            except (ProcessLookupError, PermissionError):
                pass
        if signum == signal.SIGKILL:
            if status is None:
                _, wait_status = os.waitpid(leader, 0)
                status = exit_code(wait_status)
            break
        time.sleep(0.02)

    return status


def relay(master, leader):
    os.set_blocking(master, False)
    commands = bytearray()
    pending_input = bytearray()
    status = None
    try:
        frame(READY, str(leader).encode())
        while not stopping:
            readable, writable, _ = select.select([0, master], [master] if pending_input else [], [], 0.05)
            if 0 in readable:
                chunk = os.read(0, 32768)
                if not chunk:
                    break
                commands.extend(chunk)
                while b"\n" in commands:
                    line, _, commands = commands.partition(b"\n")
                    command = json.loads(line)
                    if command["type"] == "input":
                        if len(pending_input) > 256 * 1024:
                            frame(ERROR, b"Terminal input buffer is full.")
                        else:
                            pending_input.extend(base64.b64decode(command["data"]))
                    elif command["type"] == "resize":
                        resize(master, command["cols"], command["rows"])
                    elif command["signal"] == "EOF":
                        pending_input.extend(termios.tcgetattr(master)[6][termios.VEOF])
                    else:
                        send_group(foreground(master, leader), getattr(signal, command["signal"]))
                        pending_input.clear()

            if master in writable and pending_input:
                try:
                    del pending_input[:os.write(master, pending_input)]
                except BlockingIOError:
                    pass

            if master in readable:
                try:
                    data = os.read(master, 32768)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    data = b""
                if not data:
                    break
                frame(OUTPUT, data)

            status = reap(leader)
            # Drain anything the program wrote before exiting, even if a background
            # job still has the slave open.
            if status is not None:
                while select.select([master], [], [], 0)[0]:
                    try:
                        data = os.read(master, 32768)
                    except OSError as error:
                        if error.errno != errno.EIO:
                            raise
                        break
                    if not data:
                        break
                    frame(OUTPUT, data)
                break
    finally:
        if status is None:
            status = reap(leader)
        status = cleanup(master, leader, status)
    return status


def stop(_signum, _frame):
    global stopping
    stopping = True


def main():
    cols, rows = map(int, sys.argv[1:3])
    ready_read, ready_write = os.pipe()
    leader, master = pty.fork()
    if leader == 0:
        os.close(ready_read)
        try:
            resize(0, cols, rows)
            os.write(ready_write, b"1")
            os.close(ready_write)
            os.execv(sys.argv[3], sys.argv[3:])
        except OSError as error:
            print(error, file=sys.stderr, flush=True)
            os._exit(127)

    os.close(ready_write)
    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, stop)
    ready = os.read(ready_read, 1)
    os.close(ready_read)
    if not ready:
        status = cleanup(master, leader, reap(leader))
        frame(ERROR, b"Could not initialize the pseudo-terminal.")
    else:
        status = relay(master, leader)
    frame(EXIT, str(status if status >= 0 else 128 - status).encode())


if __name__ == "__main__":
    main()
