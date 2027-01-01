#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/seccomp.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

// Linux x86-64 only. Both policies survive fork and exec. Never fall back.
#define CHECK(x) do { if (!(x)) { perror(#x); exit(90); } } while (0)
#define DENY(n) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, SYS_##n, 0, 1), \
                BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ERRNO | EPERM)
static void isolate(void) {
  CHECK(getuid() == 65534 && prctl(PR_GET_NO_NEW_PRIVS,0,0,0,0) == 1);
  CHECK(syscall(SYS_landlock_create_ruleset,NULL,0,LANDLOCK_CREATE_RULESET_VERSION) >= 3);
  struct landlock_ruleset_attr rules = { .handled_access_fs =
    LANDLOCK_ACCESS_FS_WRITE_FILE | LANDLOCK_ACCESS_FS_TRUNCATE | LANDLOCK_ACCESS_FS_REFER |
    LANDLOCK_ACCESS_FS_REMOVE_DIR | LANDLOCK_ACCESS_FS_REMOVE_FILE | LANDLOCK_ACCESS_FS_MAKE_DIR |
    LANDLOCK_ACCESS_FS_MAKE_REG | LANDLOCK_ACCESS_FS_MAKE_SYM | LANDLOCK_ACCESS_FS_MAKE_SOCK |
    LANDLOCK_ACCESS_FS_MAKE_FIFO | LANDLOCK_ACCESS_FS_MAKE_BLOCK | LANDLOCK_ACCESS_FS_MAKE_CHAR };
  int fd = syscall(SYS_landlock_create_ruleset,&rules,sizeof rules,0);
  CHECK(fd >= 0);
  struct landlock_path_beneath_attr path = { .parent_fd = open("/tmp",O_PATH|O_DIRECTORY),
    .allowed_access = rules.handled_access_fs };
  CHECK(path.parent_fd >= 0);
  CHECK(!syscall(SYS_landlock_add_rule,fd,LANDLOCK_RULE_PATH_BENEATH,&path,0));
  CHECK(!syscall(SYS_landlock_restrict_self,fd,0));
  close(fd);
  close(path.parent_fd);
  struct sock_filter filter[] = {
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,arch)),
    BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,AUDIT_ARCH_X86_64,1,0),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_KILL_PROCESS),
    BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,nr)),
    BPF_JUMP(BPF_JMP|BPF_JGE|BPF_K,0x40000000,0,1),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_KILL_PROCESS),
    DENY(socket), DENY(socketpair), DENY(connect), DENY(bind), DENY(listen),
    DENY(accept), DENY(accept4), DENY(sendto), DENY(sendmsg), DENY(sendmmsg),
    DENY(io_uring_setup), DENY(setns), DENY(unshare),
    BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_ALLOW)
  };
  struct sock_fprog program = { .len = sizeof filter / sizeof filter[0], .filter = filter };
  CHECK(!prctl(PR_SET_SECCOMP,SECCOMP_MODE_FILTER,&program));
}
static void probe(void) {
  CHECK(socket(AF_INET,SOCK_STREAM,0) == -1 && errno == EPERM);
  CHECK(socket(AF_INET6,SOCK_DGRAM,0) == -1 && errno == EPERM);
  CHECK(socket(AF_UNIX,SOCK_STREAM,0) == -1 && errno == EPERM);
  CHECK(open("/dev/null",O_WRONLY) == -1 && errno == EACCES);
}
int main(void) {
  CHECK(!close_range(3,~0U,0));
  isolate();
  probe();
  pid_t child = fork();
  CHECK(child >= 0);
  if (!child) { probe(); _exit(0); }
  int status;
  CHECK(waitpid(child,&status,0) == child && status == 0);
  char *env[] = {"HOME=/tmp","TMPDIR=/tmp","PATH=/usr/local/bin:/usr/bin:/bin",NULL};
  execle("/usr/local/bin/node","node","--test-name-pattern=^isolated four-row","/work/preflight.mjs",NULL,env);
  return 91;
}
