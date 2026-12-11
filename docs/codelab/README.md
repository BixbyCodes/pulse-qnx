# QNX 8.0 on a Mac you don't own the right CPU for

**A codelab: get QNX 8.0 running, cross-compile C for it, and watch a priority
inversion happen — on an Apple Silicon MacBook, for free, in about 90 minutes.**

You will finish with a QNX 8.0 system you can SSH into, a C program you compiled
with `qcc` running on it, and a reproducible demonstration of the failure mode
that priority inheritance exists to prevent.

---

## Who this is for

You want to learn QNX. You have a MacBook. Those two facts are in conflict, and
the official documentation states the conflict without resolving it:

> QNX SDP isn't supported on host systems that use ARM processors.
>
> QNX SDP 8.0 doesn't support macOS.

Supported hosts are Windows 11, Ubuntu 22.04/24.04 LTS, or RHEL 9 — **x86_64
only**. An M1/M2/M3 Mac is the wrong architecture *and* the wrong OS. Neither
Docker nor UTM fixes it: emulating x86_64 on Apple Silicon to then emulate a QNX
target inside it is slow enough to be useless, and the one community guide that
manages it asks for 16 GB of RAM and ~55 GB of disk.

This codelab takes the other road: **do the x86_64 part somewhere else, for
free.** GitHub Codespaces gives every account a free monthly allowance of a
4-core x86_64 Ubuntu 22.04 machine, which is exactly the supported host.

### What you need

- A GitHub account (the free Codespaces allowance is enough)
- A myQNX account — free, and the licence we use is free for non-commercial use
- About 90 minutes, most of it waiting for downloads

### What you do *not* need

- An x86_64 computer
- A QNX board
- Any money

---

## Part 0 — The shape of the problem

Before the commands, the map. Four things have to happen:

1. **A supported host.** x86_64 Ubuntu 22.04. This is the part your Mac cannot do.
2. **A licence.** QNX 8.0 is free for non-commercial use, but the licence must be
   *deployed to your account*, not merely registered.
3. **The SDP.** The compiler (`qcc`), headers and libraries for the QNX target.
4. **A target to run on.** A QNX system. We build a small one and run it in QEMU.

Each has at least one place where the obvious move is the wrong one. Those are
marked **⚠ Trap** below. They are the reason this codelab exists; the happy path
is twenty minutes.

---

## Part 1 — A supported host, for free

Create a repository (or fork any small one), then **Code → Codespaces → Create
codespace**. Add a `.devcontainer/devcontainer.json` so you get the right image:

```json
{
  "name": "QNX 8.0 dev host",
  "image": "mcr.microsoft.com/devcontainers/base:ubuntu-22.04",
  "features": { "ghcr.io/devcontainers/features/node:1": { "version": "22" } },
  "hostRequirements": { "cpus": 4, "memory": "16gb", "storage": "32gb" },
  "forwardPorts": [5173, 7070]
}
```

Confirm you got what you asked for:

```bash
uname -m          # must print x86_64
lsb_release -ds   # Ubuntu 22.04.x LTS
nproc; free -g
df -h /workspaces
```

> **⚠ Trap: check free space on the right filesystem.**
> A codespace has several volumes with very different sizes. `/vscode` is editor
> storage and small; the one that matters is `/workspaces`, which is also the one
> that survives the codespace being stopped and restarted. Install into
> `/workspaces`, not into `$HOME`, or you will redo this after every suspend.

Install the dependencies. QEMU runs the target; the Java runtime is for QNX
Software Center, which is an Eclipse application:

```bash
sudo apt-get update
sudo apt-get install -y qemu-system-x86 qemu-utils default-jre
```

> **No `/dev/kvm` in a codespace.** QEMU will fall back to TCG, pure software
> emulation. It works. It is slow — boots take a minute or two — and it is not
> real-time, which matters for Part 6.

---

## Part 2 — The licence

Create a myQNX account at <https://www.qnx.com/account/>, then go **directly** to:

<https://www.qnx.com/products/everywhere/>

> **⚠ Trap: there is no "Get your free license" button.**
> Guides refer to one. The page uses inline text links instead. Worse, the "Get
> Started" button elsewhere on the site logs you in with
> `returnaddress=/products/evaluation/` and lands you on the **30-day commercial
> evaluation** — a different, expiring licence. If you see a 30-day countdown you
> took the wrong door. Go back to the `/products/everywhere/` URL directly.

Claim the licence, then open the **myQNX License Manager** and check its status.

> **⚠ Trap: registered is not deployed.**
> A licence can sit in your account as "Available — click to deploy to user/s".
> Until you deploy it to yourself, downloads are refused and the installer starts
> asking for a Product Serial Number. Deploy it.

You now have a licence key shaped like `XXXX-XXXX-XXXX-XXXX-XXXX`. **Treat it as a
secret.** Do not put it in a repo, a script, a screenshot or a video. Everything
below reads it interactively and writes it nowhere.

---

## Part 3 — Install the SDP, headlessly

Download QNX Software Center for Linux from
<https://www.qnx.com/download/group.html?programid=29178>.

> **⚠ Trap: the download button is labelled "Register".**
> Not "Download". You are looking for *QNX Software Center 2.0.4 — Linux Hosts*,
> file `qnx-setup-2.0.4-*-linux.run`, about 100 MB.

Get it into your codespace by dragging it from Finder onto the file list in VS
Code's sidebar. Then verify it arrived whole — a truncated upload fails later in
a confusing way:

```bash
md5sum qnx-setup-*.run    # compare with the hash on the download page
```

### Install without a display

> **⚠ Trap: the installer opens a GUI by default.**
> Your codespace has no display, so it fails or hangs. The arguments that prevent
> this are positional and documented only in QNX's *unattended installation*
> note, not in the ordinary install instructions:

```bash
chmod a+x qnx-setup-*.run
# force-override       overwrite any previous install
# disable-auto-start   do NOT launch the GUI afterwards
# agree-to-license-terms
# last argument        the parent directory
./qnx-setup-*.run force-override disable-auto-start agree-to-license-terms /workspaces/.qnx
```

Do **not** run it under `sudo`. Install as the user who will use it.

### Activate the licence

```bash
QSC=/workspaces/.qnx/qnxsoftwarecenter/qnxsoftwarecenter_clt
"$QSC" -myqnx.user="you@example.com" -myqnx.password="..." \
       -syncLicenseKeys -addLicenseKey "YOUR-KEY" -listLicenseKeys
```

You should see `[YOUR-KEY] - Activated`.

> **⚠ Trap: your login is your email address, and activation is not a credential
> test.** Licence activation succeeds against a local licence store, so it will
> report success with credentials the download server later rejects. If the next
> step fails with *"Authentication failed, check credentials and try again"*,
> the problem is here, not there. Check two things: the email is the one on your
> myQNX **profile** page (not your display name, not a similar address), and the
> account actually has a password — if you created it through a single sign-on
> button there may be no password set at all, and you have been typing your
> Google one. Reset it at <https://www.qnx.com/account/>.
>
> QNX's CLI also warns that `-myqnx.password` is written to its log in cleartext.
> Pass credentials in an options file (`@file`, one argument per line, mode 0600)
> if you care, and delete it afterwards.

### Install QNX 8.0

```bash
"$QSC" @opts -mirrorBaseline qnx800
"$QSC" @opts -destination /workspaces/.qnx800 -installBaseline com.qnx.qnx800
```

> **⚠ Trap: `-mirrorBaseline` is not optional.**
> Skipping it looks reasonable — mirroring sounds like something for offline
> multi-machine deployments — and `-installBaseline` fails immediately with
> *"Cannot find anything in local repository, run with -mirrorBaseline first"*.
> The Software Center installs from a local mirror; it does not stream packages.

> **⚠ Trap: `Connect timed out` during install is usually not your network.**
> The install opens many parallel connections to `www.qnx.com` and some get
> timed out at the far end, after the mirror step succeeded moments earlier.
> Retry; raise the Eclipse file-transfer timeouts if it persists:
> ```
> -vmargs -Dorg.eclipse.ecf.provider.filetransfer.retrieve.connectTimeout=240000
> ```

Verify:

```bash
source /workspaces/.qnx800/qnxsdp-env.sh
qcc -V
```

You should see `gcc_ntox86_64` and `gcc_ntoaarch64le`. **You now have a QNX
cross-compiler on a machine you are renting for free from inside a browser.**

---

## Part 4 — Build a target and boot it

There are two ways to get something to run. Take the second.

1. The **prebuilt quickstart QEMU image**: a large download that unpacks to a
   preallocated disk of tens of GB. Your codespace has about 29 GB.
2. **`mkqnximage`**, which ships with the SDP and *builds* an image to order.
   The result here is **173 MB**.

```bash
source /workspaces/.qnx800/qnxsdp-env.sh
mkdir -p /workspaces/qnx-vm && cd /workspaces/qnx-vm

mkqnximage --type=qemu --build \
           --secure-procfs=no \
           --ssh-ident="$HOME/.ssh/id_ed25519.pub"
```

> **⚠ Trap: `--ssh-ident` is what enables root SSH.**
> It looks like a convenience flag for passwordless login. It is not. Without an
> identity file `mkqnximage` prints a notice and **disables root SSH entirely**,
> and you will spend an hour wondering why the root password you set is refused.
> Generate a key first (`ssh-keygen -t ed25519 -N ""`) and pass the public half.
> If you genuinely want no root SSH, pass `--ssh-ident=none` to silence the notice.

> **⚠ Trap: `--secure-procfs=no` matters more than it sounds.**
> With the default, `/proc/<pid>` is restricted to processes holding
> `XPROCESS_QUERY` or `XPROCESS_DEBUG`. `pidin` silently skips what it cannot
> read, so as a normal user you see **three processes on a 27-process system** —
> your sshd session, your shell, and `pidin` itself — with no error whatsoever.
> You will think the system is empty. (Even with this off you will want to be
> root; ordinary file ownership still applies.)

### Boot it

Before writing a QEMU command line, read what the image expects. The build
generated these:

```bash
grep -o 'vtnet[0-9]' output/build/start_net.sh   # the network interface
grep devb output/build/startup.sh                # the disk driver
```

On this image: `vtnet0` and `devb-eide`.

> **⚠ Trap: the NIC must match or you get a healthy system with no network.**
> `vtnet0` is **virtio-net**, so the device is `virtio-net-pci`. Guess `e1000`
> and QNX boots perfectly, prints no error, and never gets an address — which
> from the outside is indistinguishable from a hang. `devb-eide` means the disk
> stays `if=ide`.

```bash
qemu-system-x86_64 \
  -accel tcg,thread=multi -cpu max \
  -smp 2 -m 1G \
  -kernel output/ifs.bin \
  -drive file=output/disk-qemu,format=raw,if=ide \
  -netdev user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22 \
  -device virtio-net-pci,netdev=net0 \
  -display none -serial mon:stdio
```

Wait for `Startup complete`, then from another terminal:

```bash
ssh -p 2222 root@127.0.0.1         # via the key you passed to --ssh-ident
ssh -p 2222 qnxuser@127.0.0.1      # password: qnxuser
```

**Use root.** `--secure-procfs=no` relaxes the capability check, but ordinary file
ownership on `/proc/<pid>` still applies, so as `qnxuser` `pidin` still shows you
a fraction of the system — and still says nothing about it. As `qnxuser` this
image gave **4 lines** of `pidin` output; as root, **114**.

> **⚠ Trap: do not wait for the port, wait for the banner.**
> QEMU's `hostfwd` listens the moment QEMU starts and only dials the guest when
> something connects, so a TCP connect succeeds instantly and tells you nothing.
> Scripts that poll the port declare success seconds into a two-minute boot, and
> the next command fails with *"Connection timed out during banner exchange"*.
> Wait for a line beginning `SSH-`.

### Look around

```bash
pidin                 # processes and threads
pidin -p procnto info # kernel info
pidin ch              # channels
pidin fds             # connections
hogs -i 2             # CPU usage
slog2info             # the system log
```

> **⚠ Trap: two of those are not what the older docs say.**
> `hogs -n` returns `Invalid option 'n'` on QNX 8. And `sloginfo` does not
> exist — it is **`slog2info`**; the old name is QNX 6 era and gets you
> *"cannot execute - No such file or directory"*.

---

## Part 5 — Cross-compile C for QNX

```c
/* hello.c */
#include <stdio.h>
#include <sys/neutrino.h>
#include <sys/syspage.h>

int main(void) {
    printf("QNX, %d CPUs, clock cycles now %llu\n",
           _syspage_ptr->num_cpu, (unsigned long long)ClockCycles());
    return 0;
}
```

```bash
source /workspaces/.qnx800/qnxsdp-env.sh
qcc -Vgcc_ntox86_64 -Wall -O2 -o hello hello.c
scp -P 2222 hello qnxuser@127.0.0.1:/data/home/qnxuser/
ssh -p 2222 qnxuser@127.0.0.1 ./hello
```

For ARM targets — a Raspberry Pi, an i.MX board — change one flag:
`-Vgcc_ntoaarch64le`.

---

## Part 6 — Make a priority inversion happen

Now the part worth understanding.

### The mechanism

QNX message passing is synchronous. A client calls `MsgSend()` and blocks; the
server `MsgReceive()`s, does the work, and `MsgReply()`s. While it blocks, the
client's thread is in **`REPLY`** state and `pidin` shows which server it is
waiting on.

A low-priority server would be a disaster for this design: any high-priority
client calling it would be stuck behind the server's own low priority. So QNX
applies **priority inheritance** — while handling your message, the server thread
runs *at your priority*. It is on by default and it is why the architecture works.

`_NTO_CHF_FIXED_PRIORITY` turns it off for a channel. There are legitimate uses.
There is also the case where somebody set it without thinking, and now the system
misses deadlines under load for reasons invisible in the source.

### Build it

Three processes, because a thread blocked on its own process is not a
message-passing edge:

| | priority | what it does |
|---|---|---|
| server | 4 | `ChannelCreate(_NTO_CHF_FIXED_PRIORITY)`, 3s of CPU work per request |
| client | 22 | `MsgSend` every 5s, blocks for the reply |
| hog | 8 | burns CPU, one thread per core |

Full source: [`target/inversion/inversion.c`](../../target/inversion/inversion.c)
— one file, three roles chosen from `basename(argv[0])`. Condensed to the part
that matters:

```c
/* Server: the one flag this whole codelab is about. */
int chid = ChannelCreate(fixed_priority ? _NTO_CHF_FIXED_PRIORITY : 0);

for (;;) {
    int rcvid = MsgReceive(chid, &req, sizeof req, &info);
    if (rcvid == 0) continue;              /* a pulse, not a message */

    /* With inheritance ON this prints the CLIENT's priority, not ours. */
    printf("serving at priority %d\n", current_priority());

    burn_cpu(work_ms);                     /* real work, not a sleep */
    MsgReply(rcvid, 0, &resp, sizeof resp);
}
```

```c
/* Client. Between these two lines it is REPLY-blocked. */
int coid = ConnectAttach(ND_LOCAL_NODE, server_pid, chid, _NTO_SIDE_CHANNEL, 0);
MsgSend(coid, &req, sizeof req, &resp, sizeof resp);
```

> **Why the server burns CPU instead of sleeping.** A sleeping thread yields, so
> the hog never actually delays it and no inversion occurs. The server has to be
> a thread that *wants* to run and cannot get the CPU.

> **Why the hog is priority 8.** `sshd` and most QNX service processes run at 10.
> Two CPU-bound threads at 10 fight your own SSH session, and under TCG that is
> the difference between slow and unusable. 8 is still far above the server's 4.

### Watch it

```bash
./pulse-server &    # priority 4, inheritance defeated
./pulse-hog &       # priority 8
./pulse-client &    # priority 22
pidin | grep pulse
```

```
  708629   1 ./pulse-server     4r READY           ← wants the CPU, cannot have it
  790550   3 ./pulse-hog        8r RUNNING         ← has it
  872471   1 ./pulse-client    22r REPLY   708629  ← highest priority, waiting
```

Read that top to bottom. The **highest-priority thread in the system** is parked,
waiting on the **lowest-priority** one, which is itself waiting behind a
middling CPU hog. Every priority number in the system is now a lie about what
actually runs first.

### Now remove one flag

```bash
./pulse-server --inherit &     # the only change: no _NTO_CHF_FIXED_PRIORITY
```

```
server  req 1 served at priority 22, 3014ms wall for 3000ms of work
```

The server is lifted to 22 for the duration of the call, outranks the hog, and
finishes in the time the work actually takes. Same three processes, same load,
one flag.

This is the whole lesson: **the bug is not visible in the code.** Both versions
compile, both are correct-looking, both work under light load. The difference
only exists while the system is running, under contention, which is why you need
to be able to look at a running system.

> **⚠ A caveat you should state out loud.** Under TCG the guest stalls for tens
> of milliseconds at a time. The inversion is real and the ordering is real; the
> millisecond figures are not real-time measurements. On hardware, or with KVM on
> an x86_64 host, they would be.

---

## What you built

- QNX 8.0 running, on a machine you don't own, from a Mac that cannot host it
- `qcc` producing x86_64 and aarch64 QNX binaries
- A reproducible priority inversion, and its one-flag fix
- A feel for why `pidin`'s `Blocked` column is the most useful text on the system

## Where to go next

- **`pidin`'s `Blocked` column means three different things** depending on STATE:
  a pid for `REPLY`/`SEND`, a **channel id** for `RECEIVE`, a sync object address
  for `SEM`/`MUTEX`. Reading it as a pid throughout is the single easiest way to
  misunderstand a QNX system, and an idle board will hand you dozens of
  plausible, entirely fictional edges.
- Try `--inherit` with the hog at priority 23, above the client. Inheritance
  cannot save you from a hog that outranks the client itself — inheritance fixes
  inversion, not starvation.
- Build for ARM (`-Vgcc_ntoaarch64le`) and run it on a Raspberry Pi 4.
- Point [Pulse](../../README.md) at the target and watch the same inversion as a
  graph.

## Licence

MIT, same as the rest of this repository. Reuse it, teach from it.
