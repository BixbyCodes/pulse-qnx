# Cross-compiles the inversion demo for QNX 8.0 with qcc.
#
# Needs the SDP environment:   source $SDP/qnxsdp-env.sh
# Then:                        make            (x86_64, the QEMU target)
#                              make ARCH=aarch64le
#
# Three names, one binary: the program picks its role from argv[0] so the
# processes are told apart in pidin, and so in Pulse.

ARCH    ?= x86_64
QCC     ?= qcc
CFLAGS  ?= -Vgcc_nto$(ARCH) -Wall -Wextra -O2
LDFLAGS ?= -Vgcc_nto$(ARCH)

BIN     := pulse-inversion
LINKS   := pulse-server pulse-client pulse-hog
OUT     := build/$(ARCH)

.PHONY: all clean install-info

all: $(addprefix $(OUT)/,$(BIN) $(LINKS))

$(OUT)/$(BIN): inversion.c | $(OUT)
	$(QCC) $(CFLAGS) -o $@ $<

# Copies rather than symlinks: they are scp'd to a target whose filesystem may
# not preserve links, and a broken link there is a confusing failure.
$(OUT)/pulse-%: $(OUT)/$(BIN)
	cp $< $@

$(OUT):
	mkdir -p $(OUT)

clean:
	rm -rf build

install-info:
	@echo "Copy $(OUT)/pulse-* to the target, then run, each in its own shell:"
	@echo "  ./pulse-server      # priority 4, inheritance defeated"
	@echo "  ./pulse-hog         # priority 10, one thread per CPU"
	@echo "  ./pulse-client      # priority 22, blocks on the server"
	@echo "For the control case, start the server with --inherit."
