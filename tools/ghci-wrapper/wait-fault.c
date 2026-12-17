/* Test-only interposition. Actual waitpid reaps the test child before
   simulated ECHILD, so fault injection never abandons a live fixture. */
#include <sys/wait.h>
#include <sys/event.h>
#include <mach-o/dyld.h>
#include <stdint.h>
#include <errno.h>
#include <signal.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static int interrupted, ownership_lost;

static pid_t injected_waitpid(pid_t pid, int *status, int options)
{
    const char *fault = getenv("WAIT_FAULT");
    if (fault && strcmp(fault, "eintr") == 0 && !interrupted++) {
        const char message[] = "INJECTED EINTR\n";
        (void)write(STDERR_FILENO, message, sizeof message - 1);
        errno = EINTR;
        return -1;
    }
    pid_t result = waitpid(pid, status, options);
    if (fault && strcmp(fault, "echild") == 0 && result > 0) {
        ownership_lost = 1;
        errno = ECHILD;
        return -1;
    }
    return result;
}

static int injected_kill(pid_t pid, int number)
{
    if (ownership_lost) {
        const char message[] = "INVALID SIGNAL AFTER OWNERSHIP LOSS\n";
        (void)write(STDERR_FILENO, message, sizeof message - 1);
        _exit(99);
    }
    return kill(pid, number);
}

/* Target the fixture wrapper executable only, even after it forks/execs. */
static bool target_executable(void)
{
    const char *target = getenv("FAULT_EXE");
    char executable[4096];
    uint32_t size = sizeof executable;
    return target && _NSGetExecutablePath(executable, &size) == 0 &&
           strcmp(executable, target) == 0;
}

static ssize_t injected_write(int fd, const void *buffer, size_t count)
{
    const char *fault = getenv("WRITE_FAULT");
    if (fd == STDOUT_FILENO && count && fault && target_executable()) {
        if (strcmp(fault, "zero") == 0)
            return 0;
        if (strcmp(fault, "enospc") == 0) {
            errno = ENOSPC;
            return -1;
        }
    }
    return write(fd, buffer, count);
}

static bool startup_fault(const char *point)
{
    const char *fault = getenv("STARTUP_FAULT");
    return fault && strcmp(fault, point) == 0 && target_executable();
}

static int injected_kqueue(void)
{
    if (startup_fault("kqueue")) {
        errno = EMFILE;
        return -1;
    }
    return kqueue();
}

static int injected_pipe(int ends[2])
{
    if (startup_fault("pipe")) {
        errno = EMFILE;
        return -1;
    }
    return pipe(ends);
}

static int injected_sigaction(int number, const struct sigaction *action,
                              struct sigaction *previous)
{
    if (number == SIGCHLD && startup_fault("signals")) {
        errno = EINVAL;
        return -1;
    }
    return sigaction(number, action, previous);
}

static int injected_dup2(int source, int target)
{
    if (target == STDIN_FILENO && startup_fault("child-setup")) {
        errno = EBADF;
        return -1;
    }
    return dup2(source, target);
}

#define INTERPOSE(replacement, original) \
    __attribute__((used)) static struct { const void *replacement; const void *original; } \
    interpose_##original __attribute__((section("__DATA,__interpose"))) = { \
        (const void *)(replacement), (const void *)(original) \
    }

INTERPOSE(injected_waitpid, waitpid);
INTERPOSE(injected_kill, kill);
INTERPOSE(injected_write, write);
INTERPOSE(injected_kqueue, kqueue);
INTERPOSE(injected_pipe, pipe);
INTERPOSE(injected_sigaction, sigaction);
INTERPOSE(injected_dup2, dup2);
