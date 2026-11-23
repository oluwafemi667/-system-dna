/*
 * seccomp-exec: install a seccomp-bpf denylist, then exec the given command.
 *
 * Usage: seccomp-exec -- command [args...]
 *
 * This is DEFENSE IN DEPTH under the network namespace, the dropped capabilities and the
 * read-only filesystem. It is a denylist, not the allowlist spec 6.2 asks for. Moving to an
 * allowlist needs the syscall set of the real extractor workload traced on the production image;
 * see docs/m3a-report.md.
 *
 * Fails closed: if the filter cannot be installed, the command is not executed.
 */
#define _GNU_SOURCE
#include <errno.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <sched.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <unistd.h>

#if defined(__x86_64__)
#define SD_AUDIT_ARCH AUDIT_ARCH_X86_64
#elif defined(__aarch64__)
#define SD_AUDIT_ARCH AUDIT_ARCH_AARCH64
#else
#error "unsupported architecture"
#endif

#define MAX_INSNS 256
static struct sock_filter prog[MAX_INSNS];
static unsigned n = 0;

static void emit(unsigned short code, unsigned char jt, unsigned char jf, unsigned k) {
  if (n >= MAX_INSNS) { fprintf(stderr, "seccomp-exec: filter too large\n"); exit(111); }
  prog[n].code = code; prog[n].jt = jt; prog[n].jf = jf; prog[n].k = k; n++;
}
#define LD_NR() emit(BPF_LD | BPF_W | BPF_ABS, 0, 0, offsetof(struct seccomp_data, nr))
#define LD_ARG0() emit(BPF_LD | BPF_W | BPF_ABS, 0, 0, offsetof(struct seccomp_data, args[0]))
#define RET(v) emit(BPF_RET | BPF_K, 0, 0, (v))
#define DENY_EPERM (SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA))
#define DENY_ENOSYS (SECCOMP_RET_ERRNO | (ENOSYS & SECCOMP_RET_DATA))

/* Deny `nr` with EPERM when the syscall exists on this architecture. */
#define DENY(nr_) do { LD_NR(); emit(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, (nr_)); RET(DENY_EPERM); } while (0)

int main(int argc, char **argv) {
  if (argc < 3 || strcmp(argv[1], "--") != 0) { fprintf(stderr, "usage: seccomp-exec -- cmd [args]\n"); return 64; }

  /* Wrong architecture (for example a 32-bit compat call): kill. */
  emit(BPF_LD | BPF_W | BPF_ABS, 0, 0, offsetof(struct seccomp_data, arch));
  emit(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, SD_AUDIT_ARCH);
  RET(SECCOMP_RET_KILL_PROCESS);

#define D(x) DENY(x)
#ifdef __NR_ptrace
  D(__NR_ptrace);
#endif
  D(__NR_process_vm_readv); D(__NR_process_vm_writev);
  D(__NR_mount); D(__NR_umount2); D(__NR_pivot_root); D(__NR_chroot);
  D(__NR_setns); D(__NR_unshare);
  D(__NR_kexec_load); D(__NR_init_module); D(__NR_finit_module); D(__NR_delete_module);
  D(__NR_bpf); D(__NR_perf_event_open); D(__NR_keyctl); D(__NR_add_key); D(__NR_request_key);
  D(__NR_userfaultfd); D(__NR_open_by_handle_at); D(__NR_name_to_handle_at);
  D(__NR_reboot); D(__NR_swapon); D(__NR_swapoff);
  D(__NR_settimeofday); D(__NR_clock_settime); D(__NR_clock_adjtime); D(__NR_adjtimex);
  D(__NR_acct); D(__NR_quotactl); D(__NR_syslog);
  D(__NR_mknod); D(__NR_mknodat);
  D(__NR_io_uring_setup); D(__NR_io_uring_enter); D(__NR_io_uring_register);
#ifdef __NR_iopl
  D(__NR_iopl);
#endif
#ifdef __NR_ioperm
  D(__NR_ioperm);
#endif
#ifdef __NR_lookup_dcookie
  D(__NR_lookup_dcookie);
#endif
#ifdef __NR_move_mount
  D(__NR_move_mount); D(__NR_open_tree); D(__NR_fsopen); D(__NR_fsmount); D(__NR_fsconfig); D(__NR_fspick); D(__NR_mount_setattr);
#endif

  /* clone3 cannot be inspected (flags are behind a pointer). ENOSYS makes glibc fall back to clone. */
  LD_NR(); emit(BPF_JMP | BPF_JEQ | BPF_K, 0, 1, __NR_clone3); RET(DENY_ENOSYS);

  /* clone: refuse any namespace flag. */
  LD_NR(); emit(BPF_JMP | BPF_JEQ | BPF_K, 0, 4, __NR_clone);
  LD_ARG0();
  emit(BPF_ALU | BPF_AND | BPF_K, 0, 0,
       CLONE_NEWNS | CLONE_NEWCGROUP | CLONE_NEWUTS | CLONE_NEWIPC | CLONE_NEWUSER | CLONE_NEWPID | CLONE_NEWNET);
  emit(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, 0);
  RET(DENY_EPERM);
  /* (the jump above falls through to the final ALLOW when no namespace flag is set) */

  /* socket: only AF_UNIX. Network namespaces already leave nothing to reach; this is a second lock. */
  LD_NR(); emit(BPF_JMP | BPF_JEQ | BPF_K, 0, 4, __NR_socket);
  LD_ARG0();
  emit(BPF_JMP | BPF_JEQ | BPF_K, 1, 0, AF_UNIX);
  RET(SECCOMP_RET_ERRNO | (EACCES & SECCOMP_RET_DATA));
  RET(SECCOMP_RET_ALLOW);

  RET(SECCOMP_RET_ALLOW);

  struct sock_fprog fp = { .len = (unsigned short)n, .filter = prog };
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) { perror("seccomp-exec: no_new_privs"); return 111; }
  if (syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &fp) != 0) { perror("seccomp-exec: install filter"); return 111; }
  execvp(argv[2], &argv[2]);
  perror("seccomp-exec: exec");
  return 127;
}
