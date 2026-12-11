/*
 * pulse-inversion — a deliberate priority inversion on QNX 8.0.
 *
 * Built to give Pulse something real to detect. Everything here is genuine QNX:
 * ChannelCreate/MsgReceive/MsgReply on the server side, ConnectAttach/MsgSend on
 * the client side. No simulation, no sleeping pretending to be work.
 *
 * THE POINT
 *
 * QNX applies priority inheritance on MsgSend: while a server thread is handling
 * a message, it runs at the priority of the client that sent it. That is what
 * stops a low-priority server from becoming a priority ceiling for the whole
 * system, and it is on by default.
 *
 * _NTO_CHF_FIXED_PRIORITY turns it off. A channel created with that flag keeps
 * its receiving thread at its own priority no matter who is waiting. It exists
 * for good reasons — a server that must not be dragged to a client's priority —
 * but set it by accident and you have built an inversion into your system.
 *
 * The failure is invisible in the code: both versions are the same program apart
 * from one flag, both work under light load, and the difference only shows as
 * missed deadlines when something else happens to be running. That is what makes
 * it worth visualising.
 *
 * THREE PROCESSES
 *
 * The binary is installed under three names and picks its role from argv[0], so
 * the processes are distinguishable in pidin (and so in Pulse):
 *
 *   pulse-server  priority  4, serves requests, each takes ~3s of real CPU work
 *   pulse-client  priority 22, sends a request every 5s and blocks for the reply
 *   pulse-hog     priority  8, burns CPU on every core
 *
 * Run all three and the client — the highest-priority thread in the group — waits
 * on a priority-4 server that cannot get scheduled because a priority-8 hog is
 * ahead of it. Classic inversion. Run the server with --inherit and the same
 * three processes behave perfectly, because the server is lifted to 22 while it
 * serves.
 *
 * They must be separate processes, not threads: a thread blocked on its own
 * process is not a message-passing edge, and Pulse correctly ignores it.
 */

#include <errno.h>
#include <fcntl.h>
#include <libgen.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#include <sys/neutrino.h>
#include <sys/netmgr.h>
#include <sys/syspage.h>

/* Where the server publishes its pid and chid for the client to find.
 * A name_attach() would be more idiomatic, but it creates the channel itself and
 * gives no way to pass _NTO_CHF_FIXED_PRIORITY — which is the entire subject. */
#define IDS_PATH "/tmp/pulse-inversion.ids"

#define DEFAULT_SERVER_PRIO 4
#define DEFAULT_CLIENT_PRIO 22
/* 8, not 10. sshd and most of the QNX service processes run at 10, so a hog at
 * 10 competes with the very SSH session being used to watch the demo - on a
 * TCG-emulated target that is the difference between slow and unusable. 8 is
 * still comfortably above the priority-4 server, which is all the inversion
 * needs. */
#define DEFAULT_HOG_PRIO    8
#define DEFAULT_WORK_MS     3000
#define DEFAULT_PERIOD_MS   5000

struct request  { int seq; };
struct response { int seq; long iterations; };

static volatile int running = 1;

static void on_signal(int sig) { (void)sig; running = 0; }

/* ------------------------------------------------------------------ helpers */

static int set_priority(int prio)
{
    struct sched_param param;
    int policy;

    if (pthread_getschedparam(pthread_self(), &policy, &param) != 0) {
        perror("pthread_getschedparam");
        return -1;
    }
    param.sched_priority = prio;
    if (pthread_setschedparam(pthread_self(), SCHED_RR, &param) != 0) {
        perror("pthread_setschedparam (are you root?)");
        return -1;
    }
    return 0;
}

static int current_priority(void)
{
    struct sched_param param;
    int policy;
    if (pthread_getschedparam(pthread_self(), &policy, &param) != 0) return -1;
    return param.sched_priority;
}

static long long now_ms(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (long long)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

/* Real CPU work. Deliberately not nanosleep(): a sleeping thread yields the CPU,
 * so the hog would never actually delay it and there would be no inversion to
 * see. This has to be a thread that *wants* to run and cannot. */
static long burn_cpu(int ms)
{
    long long deadline = now_ms() + ms;
    long iterations = 0;
    volatile double x = 1.0;

    while (now_ms() < deadline) {
        for (int i = 0; i < 10000; i++) x = x * 1.000001 + 0.000001;
        iterations++;
    }
    return iterations;
}

/* ------------------------------------------------------------------- server */

static int run_server(int prio, int fixed_priority, int work_ms)
{
    if (set_priority(prio) != 0) return 1;

    int flags = fixed_priority ? _NTO_CHF_FIXED_PRIORITY : 0;
    int chid = ChannelCreate(flags);
    if (chid == -1) { perror("ChannelCreate"); return 1; }

    FILE *f = fopen(IDS_PATH, "w");
    if (!f) { perror("fopen " IDS_PATH); return 1; }
    fprintf(f, "%d %d\n", (int)getpid(), chid);
    fclose(f);

    printf("server  pid=%d chid=%d priority=%d channel=%s work=%dms\n",
           (int)getpid(), chid, prio,
           fixed_priority ? "_NTO_CHF_FIXED_PRIORITY (inheritance OFF)"
                          : "default (inheritance ON)",
           work_ms);
    fflush(stdout);

    while (running) {
        struct request req;
        struct _msg_info info;

        int rcvid = MsgReceive(chid, &req, sizeof(req), &info);
        if (rcvid == -1) {
            if (errno == EINTR) continue;
            perror("MsgReceive");
            break;
        }
        if (rcvid == 0) continue;            /* a pulse, not a message */

        /* Priority here is the whole experiment. With inheritance on, QNX has
         * already raised this thread to the client's priority and this prints
         * the client's number. With _NTO_CHF_FIXED_PRIORITY it prints ours. */
        int serving_at = current_priority();
        long long t0 = now_ms();
        long iterations = burn_cpu(work_ms);
        long long elapsed = now_ms() - t0;

        printf("server  req %d served at priority %d, %lldms wall for %dms of work\n",
               req.seq, serving_at, elapsed, work_ms);
        fflush(stdout);

        struct response resp = { .seq = req.seq, .iterations = iterations };
        if (MsgReply(rcvid, 0, &resp, sizeof(resp)) == -1) perror("MsgReply");
    }

    ChannelDestroy(chid);
    unlink(IDS_PATH);
    return 0;
}

/* ------------------------------------------------------------------- client */

static int run_client(int prio, int period_ms)
{
    if (set_priority(prio) != 0) return 1;

    int server_pid = 0, chid = 0;
    for (int attempt = 0; attempt < 50 && running; attempt++) {
        FILE *f = fopen(IDS_PATH, "r");
        if (f) {
            int ok = fscanf(f, "%d %d", &server_pid, &chid) == 2;
            fclose(f);
            if (ok) break;
        }
        usleep(200000);
    }
    if (server_pid == 0) {
        fprintf(stderr, "client  no server found at %s — start pulse-server first\n", IDS_PATH);
        return 1;
    }

    int coid = ConnectAttach(ND_LOCAL_NODE, server_pid, chid, _NTO_SIDE_CHANNEL, 0);
    if (coid == -1) { perror("ConnectAttach"); return 1; }

    printf("client  pid=%d priority=%d -> server pid=%d chid=%d coid=%d\n",
           (int)getpid(), prio, server_pid, chid, coid);
    fflush(stdout);

    for (int seq = 1; running; seq++) {
        struct request req = { .seq = seq };
        struct response resp = { 0 };

        long long t0 = now_ms();
        /* Between here and the next line this thread is REPLY-blocked, and that
         * is exactly what pidin reports and Pulse draws as an edge. */
        int rc = MsgSend(coid, &req, sizeof(req), &resp, sizeof(resp));
        long long waited = now_ms() - t0;

        if (rc == -1) {
            if (errno == EINTR) break;
            perror("MsgSend");
            break;
        }
        printf("client  req %d: REPLY-blocked for %lldms\n", seq, waited);
        fflush(stdout);

        if (waited < period_ms) usleep((period_ms - waited) * 1000);
    }

    ConnectDetach(coid);
    return 0;
}

/* ---------------------------------------------------------------------- hog */

static void *hog_thread(void *arg)
{
    int prio = *(int *)arg;
    set_priority(prio);
    volatile double x = 1.0;
    while (running) for (int i = 0; i < 1000000; i++) x = x * 1.000001 + 0.000001;
    return NULL;
}

static int run_hog(int prio)
{
    /* One thread per CPU, or the server just runs on the other core and nothing
     * is ever delayed. On this QEMU target that is 2. */
    int cpus = _syspage_ptr ? _syspage_ptr->num_cpu : 1;
    if (cpus < 1) cpus = 1;

    printf("hog     pid=%d priority=%d threads=%d (one per CPU)\n",
           (int)getpid(), prio, cpus);
    fflush(stdout);

    pthread_t *tids = calloc((size_t)cpus, sizeof(pthread_t));
    if (!tids) { perror("calloc"); return 1; }
    for (int i = 0; i < cpus; i++) pthread_create(&tids[i], NULL, hog_thread, &prio);
    for (int i = 0; i < cpus; i++) pthread_join(tids[i], NULL);
    free(tids);
    return 0;
}

/* --------------------------------------------------------------------- main */

static void usage(const char *me)
{
    fprintf(stderr,
      "usage: %s [--server|--client|--hog] [options]\n"
      "\n"
      "The role also comes from the program name, so the installed links\n"
      "pulse-server, pulse-client and pulse-hog need no flag.\n"
      "\n"
      "  --priority=N   server %d, client %d, hog %d by default\n"
      "  --inherit      server only: create the channel WITHOUT\n"
      "                 _NTO_CHF_FIXED_PRIORITY, so inheritance works and\n"
      "                 no inversion occurs. The control case.\n"
      "  --work=MS      server only: CPU work per request (default %d)\n"
      "  --period=MS    client only: time between requests (default %d)\n",
      me, DEFAULT_SERVER_PRIO, DEFAULT_CLIENT_PRIO, DEFAULT_HOG_PRIO,
      DEFAULT_WORK_MS, DEFAULT_PERIOD_MS);
}

int main(int argc, char **argv)
{
    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);

    /* basename() may modify its argument on some systems, so give it a copy. */
    char argv0[256];
    snprintf(argv0, sizeof(argv0), "%s", argv[0]);
    char *base = basename(argv0);
    const char *role =
        strstr(base, "server") ? "server" :
        strstr(base, "client") ? "client" :
        strstr(base, "hog")    ? "hog"    : NULL;

    int priority = -1, inherit = 0;
    int work_ms = DEFAULT_WORK_MS, period_ms = DEFAULT_PERIOD_MS;

    for (int i = 1; i < argc; i++) {
        const char *a = argv[i];
        if      (!strcmp(a, "--server")) role = "server";
        else if (!strcmp(a, "--client")) role = "client";
        else if (!strcmp(a, "--hog"))    role = "hog";
        else if (!strcmp(a, "--inherit")) inherit = 1;
        else if (!strncmp(a, "--priority=", 11)) priority = atoi(a + 11);
        else if (!strncmp(a, "--work=", 7))      work_ms  = atoi(a + 7);
        else if (!strncmp(a, "--period=", 9))    period_ms = atoi(a + 9);
        else { usage(argv[0]); return 2; }
    }

    if (!role) { usage(argv[0]); return 2; }

    if (!strcmp(role, "server"))
        return run_server(priority < 0 ? DEFAULT_SERVER_PRIO : priority, !inherit, work_ms);
    if (!strcmp(role, "client"))
        return run_client(priority < 0 ? DEFAULT_CLIENT_PRIO : priority, period_ms);
    return run_hog(priority < 0 ? DEFAULT_HOG_PRIO : priority);
}
