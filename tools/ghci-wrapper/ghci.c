/* One macOS GHCi launch. The only signal target is our unreaped child. */
#include <sys/event.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <mach-o/dyld.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdbool.h>
#include <stdint.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#ifndef REAL_GHCI
#error Build with the absolute path to the real GHCi
#endif

enum { BUFFER_SIZE = 65536, GRACE_MS = 750, TERM_MS = 1000, KILL_MS = 2000 };
enum Stage { RUNNING, GRACE, TERMINATING, KILLING };

typedef struct {
    int source;
    int sink;
    unsigned char bytes[BUFFER_SIZE];
    size_t offset;
    size_t pending;
    size_t remaining_after_reap;
} Stream;

typedef struct {
    int queue;
    pid_t child;
    int status;
    int original_flags[3];
    bool parent_lost;
    bool failed;
    enum Stage stage;
    int shutdown_status;
    int64_t deadline;
    int64_t drain_deadline;
    Stream input, output, error;
} Supervisor;

static const int wake_signals[] = {SIGCHLD, SIGTERM, SIGHUP, SIGINT};
static volatile sig_atomic_t requested_signal;

static void stop_requested(int signal_number)
{
    if (!requested_signal)
        requested_signal = signal_number;
}

static int64_t now_ms(void)
{
    struct timespec now;
    clock_gettime(CLOCK_MONOTONIC, &now);
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

/* Never write blocking diagnostics to a disconnected or backpressured peer. */
static void diagnostic(const char *message)
{
    (void)write(STDERR_FILENO, message, strlen(message));
}

static int change_event(int queue, uintptr_t ident, int16_t filter,
                        uint16_t flags, uint32_t fflags)
{
    struct kevent event;
    EV_SET(&event, ident, filter, flags, fflags, 0, NULL);
    int result;
    do {
        result = kevent(queue, &event, 1, NULL, 0, NULL);
    } while (result < 0 && errno == EINTR);
    return result;
}

static bool nonblocking(int fd)
{
    int flags = fcntl(fd, F_GETFL);
    return flags >= 0 && fcntl(fd, F_SETFL, flags | O_NONBLOCK) == 0;
}

static bool signal_action(int number, void (*handler)(int))
{
    struct sigaction action = {0};
    action.sa_handler = handler;
    sigemptyset(&action.sa_mask);
    return sigaction(number, &action, NULL) == 0;
}

/* Initialization can fail before stderr is nonblocking or SIGPIPE is
   ignored. Report best-effort without hanging or changing shared flags
   permanently; the failing process exits immediately afterward. */
static void startup_diagnostic(const char *message)
{
    int flags = fcntl(STDERR_FILENO, F_GETFL);
    if (flags >= 0 && signal_action(SIGPIPE, SIG_IGN) &&
        fcntl(STDERR_FILENO, F_SETFL, flags | O_NONBLOCK) == 0) {
        diagnostic(message);
        (void)fcntl(STDERR_FILENO, F_SETFL, flags);
    }
}

static bool managed_signals(void)
{
    sigset_t set;
    sigemptyset(&set);
    for (size_t i = 0; i < sizeof wake_signals / sizeof wake_signals[0]; ++i) {
        int number = wake_signals[i];
        sigaddset(&set, number);
        // Reset inherited auto-reap so only this supervisor releases the PID.
        if (!signal_action(number, number == SIGCHLD ? SIG_DFL : stop_requested))
            return false;
    }
    sigaddset(&set, SIGPIPE);
    return signal_action(SIGPIPE, SIG_IGN) && sigprocmask(SIG_UNBLOCK, &set, NULL) == 0;
}

static bool real_tool_valid(void)
{
    char executable[4096];
    uint32_t size = sizeof executable;
    struct stat self, target;
    return REAL_GHCI[0] == '/' &&
           _NSGetExecutablePath(executable, &size) == 0 &&
           stat(executable, &self) == 0 &&
           stat(REAL_GHCI, &target) == 0 &&
           S_ISREG(target.st_mode) && access(REAL_GHCI, X_OK) == 0 &&
           (self.st_dev != target.st_dev || self.st_ino != target.st_ino);
}

static void close_fd(int *fd)
{
    if (*fd >= 0) {
        close(*fd);
        *fd = -1;
    }
}

static void lose_reader(Supervisor *supervisor, Stream *stream)
{
    stream->pending = 0;
    if (stream->sink >= 0) {
        (void)change_event(supervisor->queue, stream->sink, EVFILT_WRITE, EV_DELETE, 0);
        stream->sink = -1;
    }
}

static void close_input(Supervisor *supervisor)
{
    Stream *input = &supervisor->input;
    input->pending = 0;
    close_fd(&input->sink);
    if (input->source < 0)
        return;

    /* Restore fd 0 before closing it. It may alias an output open-file
       description (e.g. a terminal), so reassert nonblocking output
       while supervising. Never restore flags on a closed/reused fd 0. */
    bool restored = fcntl(input->source, F_SETFL, supervisor->original_flags[0]) == 0;
    close_fd(&input->source);
    bool stdout_ready = nonblocking(STDOUT_FILENO);
    bool stderr_ready = nonblocking(STDERR_FILENO);
    if (!stdout_ready)
        lose_reader(supervisor, &supervisor->output);
    if (!stderr_ready)
        lose_reader(supervisor, &supervisor->error);
    if (!restored || !stdout_ready || !stderr_ready) {
        supervisor->failed = true;
        if (stderr_ready)
            diagnostic("ghci-wrapper: cannot restore input stream flags\n");
    }
}

static void begin_shutdown(Supervisor *supervisor, int status)
{
    if (supervisor->stage != RUNNING)
        return;
    supervisor->stage = GRACE;
    supervisor->shutdown_status = status;
    supervisor->deadline = now_ms() + GRACE_MS;
    supervisor->drain_deadline = supervisor->deadline + TERM_MS + KILL_MS;
    close_input(supervisor);
}

/* Once the direct child has exited, all of its unread output has
   already entered these pipes. Snapshot that amount so an arbitrary
   inherited writer cannot extend the drain indefinitely. Preserve any
   queued bytes even when a connected consumer reads slowly. */
static void snapshot_output(Supervisor *supervisor, Stream *stream)
{
    if (stream->source < 0)
        return;
    int available;
    int result;
    do {
        result = ioctl(stream->source, FIONREAD, &available);
    } while (result < 0 && errno == EINTR);
    if (result < 0 || available < 0) {
        supervisor->failed = true;
        diagnostic("ghci-wrapper: cannot determine remaining child output\n");
        close_fd(&stream->source);
        return;
    }
    stream->remaining_after_reap = (size_t)available;
    if (!available)
        close_fd(&stream->source);
}

/* The sole reaper checks ownership on each wake, including immediately
   before escalation. An unreaped child reserves its PID even if it exits
   between waitpid and kill. Never signal after any wait failure. */
static bool check_child(Supervisor *supervisor)
{
    if (supervisor->child < 0)
        return true;
    pid_t result;
    do {
        result = waitpid(supervisor->child, &supervisor->status, WNOHANG);
    } while (result < 0 && errno == EINTR);
    if (result < 0) {
        supervisor->child = -1;
        diagnostic("ghci-wrapper: failed to confirm owned child exit\n");
        return false;
    }
    if (result > 0) {
        supervisor->child = -1;
        close_input(supervisor);
        snapshot_output(supervisor, &supervisor->output);
        snapshot_output(supervisor, &supervisor->error);
        return true;
    }
    if (supervisor->stage == RUNNING || now_ms() < supervisor->deadline)
        return true;
    if (supervisor->stage == KILLING) {
        diagnostic("ghci-wrapper: child exit unconfirmed after SIGKILL\n");
        return false;
    }
    int number = supervisor->stage == GRACE ? SIGTERM : SIGKILL;
    if (kill(supervisor->child, number) < 0 && errno != ESRCH) {
        supervisor->failed = true;
        diagnostic("ghci-wrapper: could not signal owned child\n");
    }
    supervisor->stage = number == SIGTERM ? TERMINATING : KILLING;
    supervisor->deadline = now_ms() + (number == SIGTERM ? TERM_MS : KILL_MS);
    return true;
}

/* Each pipe holds one chunk. Drain it before reading more, so a slow
   peer applies backpressure without moving or growing the buffer. */
static bool pump(Supervisor *supervisor, Stream *stream)
{
    bool input = stream == &supervisor->input;
    bool writing = stream->pending > 0;
    ssize_t count;
    if (writing) {
        count = write(stream->sink, stream->bytes + stream->offset, stream->pending);
    } else {
        if (stream->source < 0)
            return false;
        size_t limit = sizeof stream->bytes;
        if (supervisor->child < 0 && limit > stream->remaining_after_reap)
            limit = stream->remaining_after_reap;
        count = read(stream->source, stream->bytes, limit);
    }

    if (count > 0) {
        if (writing) {
            stream->offset += count;
            stream->pending -= count;
        } else {
            // Keep draining a disconnected output so its sibling stays usable.
            if (stream->sink >= 0) {
                stream->offset = 0;
                stream->pending = count;
            }
            if (supervisor->child < 0) {
                stream->remaining_after_reap -= count;
                if (!stream->remaining_after_reap)
                    close_fd(&stream->source);
            }
        }
        return true;
    }
    if (count < 0 && (errno == EAGAIN || errno == EWOULDBLOCK))
        return false;
    if (count < 0 && errno == EINTR)
        return true;

    bool eof = !writing && count == 0;
    bool disconnected = writing && count < 0 &&
        (errno == EPIPE || errno == ECONNRESET || errno == ENOTCONN);
    if (!eof && !disconnected) {
        supervisor->failed = true;
        diagnostic(writing ? "ghci-wrapper: stream write failed\n"
                           : "ghci-wrapper: stream read failed\n");
    }
    if (input)
        close_input(supervisor);
    else if (writing)
        lose_reader(supervisor, stream);
    else
        close_fd(&stream->source);
    return true;
}

static bool finished_output(const Stream *stream)
{
    return stream->source < 0 && !stream->pending;
}

static bool monitor(int queue, int fd, int16_t filter)
{
    return change_event(queue, fd, filter, EV_ADD | EV_CLEAR, 0) == 0;
}

static void handle_events(Supervisor *supervisor, bool progress)
{
    struct kevent events[8];
    // After progress, drain ready streams while still collecting exit events.
    // Otherwise sleep until an event or the next shutdown deadline.
    struct timespec timeout = {0};
    bool idle = !progress && supervisor->stage == RUNNING;
    if (!progress && supervisor->stage != RUNNING) {
        int64_t deadline = supervisor->child < 0 ? supervisor->drain_deadline : supervisor->deadline;
        int64_t ms = deadline - now_ms();
        if (ms > 0) {
            timeout.tv_sec = ms / 1000;
            timeout.tv_nsec = (ms % 1000) * 1000000;
        }
    }
    int count = kevent(supervisor->queue, NULL, 0, events, 8, idle ? NULL : &timeout);
    if (count < 0 && errno != EINTR) {
        if (!supervisor->failed)
            diagnostic("ghci-wrapper: event monitor failed\n");
        supervisor->failed = true;
        begin_shutdown(supervisor, 125);
        struct timespec retry = {.tv_nsec = 20000000};
        (void)nanosleep(&retry, NULL);
        return;
    }
    for (int i = 0; i < count; ++i) {
        struct kevent *event = &events[i];
        if ((event->flags & EV_ERROR) && event->data) {
            supervisor->failed = true;
            begin_shutdown(supervisor, 125);
            diagnostic("ghci-wrapper: event monitor failed\n");
        }
        if (event->filter == EVFILT_PROC && (event->fflags & NOTE_EXIT))
            supervisor->parent_lost = true;
        if (event->filter == EVFILT_WRITE && (event->flags & EV_EOF)) {
            if (supervisor->input.sink >= 0 &&
                event->ident == (uintptr_t)supervisor->input.sink)
                close_input(supervisor); /* child stopped reading even if no bytes queued */
            if (event->ident == STDOUT_FILENO)
                lose_reader(supervisor, &supervisor->output);
            if (event->ident == STDERR_FILENO)
                lose_reader(supervisor, &supervisor->error);
        }
    }
}

static int supervise(Supervisor *supervisor)
{
    for (;;) {
        // Reaping can itself fail to snapshot buffered output. Start the
        // shutdown deadline before waiting on a stalled output reader.
        if (!check_child(supervisor))
            return 125;
        if (supervisor->failed)
            begin_shutdown(supervisor, 125);
        if (requested_signal)
            begin_shutdown(supervisor, 128 + requested_signal);
        if (supervisor->parent_lost ||
            (supervisor->output.sink < 0 && supervisor->error.sink < 0))
            begin_shutdown(supervisor, 125);

        bool progress = pump(supervisor, &supervisor->input);
        progress |= pump(supervisor, &supervisor->output);
        progress |= pump(supervisor, &supervisor->error);
        if (supervisor->child < 0) {
            if (finished_output(&supervisor->output) &&
                finished_output(&supervisor->error))
                break;
            if (supervisor->stage != RUNNING &&
                now_ms() >= supervisor->drain_deadline)
                break;
        }
        handle_events(supervisor, progress);
    }
    if (supervisor->failed)
        return 125;
    if (supervisor->stage != RUNNING)
        return supervisor->shutdown_status;
    if (WIFEXITED(supervisor->status))
        return WEXITSTATUS(supervisor->status);
    if (WIFSIGNALED(supervisor->status))
        return 128 + WTERMSIG(supervisor->status);
    return 125;
}

static bool make_pipe(int ends[2])
{
    if (pipe(ends) < 0)
        return false;
    return fcntl(ends[0], F_SETFD, FD_CLOEXEC) == 0 &&
           fcntl(ends[1], F_SETFD, FD_CLOEXEC) == 0;
}

static void child_exec(int pipes[3][2], int queue, char **argv)
{
    if (dup2(pipes[0][0], STDIN_FILENO) < 0 ||
        dup2(pipes[1][1], STDOUT_FILENO) < 0 ||
        dup2(pipes[2][1], STDERR_FILENO) < 0) {
        startup_diagnostic("ghci-wrapper: cannot connect child standard streams\n");
        _exit(126);
    }
    for (int i = 0; i < 3; ++i) {
        close(pipes[i][0]);
        close(pipes[i][1]);
    }
    close(queue);
    // exec resets caught handlers. Only ignored SIGPIPE needs restoring.
    if (!signal_action(SIGPIPE, SIG_DFL)) {
        startup_diagnostic("ghci-wrapper: cannot configure child signals\n");
        _exit(126);
    }
    argv[0] = (char *)REAL_GHCI;
    execv(REAL_GHCI, argv);
    int result = errno == ENOENT ? 127 : 126;
    startup_diagnostic("ghci-wrapper: real GHCi exec failed\n");
    _exit(result);
}

static int startup_failure(const char *message)
{
    diagnostic(message);
    return 125;
}

static int launch(Supervisor *supervisor, pid_t parent, char **argv)
{
    if (!real_tool_valid())
        return startup_failure("ghci-wrapper: invalid or recursive real GHCi path\n");
    supervisor->queue = kqueue();
    if (supervisor->queue < 0)
        return startup_failure("ghci-wrapper: cannot create event monitor\n");
    if (parent <= 1 || getppid() != parent)
        return startup_failure("ghci-wrapper: owner lost before child launch\n");
    if (change_event(supervisor->queue, parent, EVFILT_PROC,
                     EV_ADD | EV_ONESHOT, NOTE_EXIT) < 0)
        return startup_failure("ghci-wrapper: cannot monitor parent exit\n");

    // Register before fork so even an immediately exiting child wakes us.
    // Signal filters also cover signals arriving just before kevent sleeps.
    for (size_t i = 0; i < sizeof wake_signals / sizeof wake_signals[0]; ++i) {
        if (!monitor(supervisor->queue, wake_signals[i], EVFILT_SIGNAL))
            return startup_failure("ghci-wrapper: cannot monitor signals\n");
    }

    int pipes[3][2];
    for (int i = 0; i < 3; ++i) {
        if (!make_pipe(pipes[i]))
            return startup_failure("ghci-wrapper: cannot create child pipes\n");
    }
    supervisor->input.sink = pipes[0][1];
    supervisor->output.source = pipes[1][0];
    supervisor->error.source = pipes[2][0];
    Stream *streams[] = {&supervisor->input, &supervisor->output, &supervisor->error};
    for (int i = 0; i < 3; ++i) {
        Stream *stream = streams[i];
        int pipe_fd = i == 0 ? stream->sink : stream->source;
        if (!nonblocking(pipe_fd) ||
            !monitor(supervisor->queue, stream->source, EVFILT_READ) ||
            !monitor(supervisor->queue, stream->sink, EVFILT_WRITE))
            return startup_failure("ghci-wrapper: cannot configure stream monitoring\n");
    }

    /* Check again before creating a child, including already-disconnected
       output sockets and a signal received during pipe setup. */
    handle_events(supervisor, true);
    if (requested_signal || supervisor->failed || supervisor->parent_lost ||
        getppid() != parent ||
        (supervisor->output.sink < 0 && supervisor->error.sink < 0)) {
        if (!requested_signal && !supervisor->failed)
            diagnostic("ghci-wrapper: owner lost before child launch\n");
        return requested_signal ? 128 + requested_signal : 125;
    }

    supervisor->child = fork();
    if (supervisor->child < 0)
        return startup_failure("ghci-wrapper: fork failed\n");
    if (supervisor->child == 0)
        child_exec(pipes, supervisor->queue, argv);
    close(pipes[0][0]);
    close(pipes[1][1]);
    close(pipes[2][1]);
    return supervise(supervisor);
}

int main(int argc, char **argv)
{
    (void)argc;
    /* Snapshot the immediate parent before setup; never signal it. */
    pid_t parent = getppid();
    Supervisor supervisor = {
        .child = -1,
        .input = {.source = STDIN_FILENO, .sink = -1},
        .output = {.source = -1, .sink = STDOUT_FILENO},
        .error = {.source = -1, .sink = STDERR_FILENO}
    };
    if (!managed_signals()) {
        startup_diagnostic("ghci-wrapper: cannot configure supervisor signals\n");
        return 125;
    }
    for (int fd = 0; fd < 3; ++fd) {
        supervisor.original_flags[fd] = fcntl(fd, F_GETFL);
        if (supervisor.original_flags[fd] < 0) {
            startup_diagnostic("ghci-wrapper: cannot inspect inherited standard streams\n");
            return 125;
        }
    }
    /* Restore shared description flags on return (e.g. terminal launches). */
    int result = 125;
    for (int fd = 0; fd < 3; ++fd) {
        if (!nonblocking(fd)) {
            startup_diagnostic("ghci-wrapper: cannot configure inherited standard streams\n");
            goto restore;
        }
    }
    result = launch(&supervisor, parent, argv);
restore:
    for (int fd = 0; fd < 3; ++fd) {
        if (fd != STDIN_FILENO || supervisor.input.source >= 0)
            (void)fcntl(fd, F_SETFL, supervisor.original_flags[fd]);
    }
    return result;
}
