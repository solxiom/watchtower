#!/bin/sh
# CA-12 cataloged Git leaf. Argv-only: the owning TaskHandler is the only
# caller (through LeafRuntimeInvoker/TaskLeafCapability), and it always
# supplies a closed, fully-constructed argv from validated typed fields —
# this script performs no interpolation, no shell evaluation, and accepts no
# remote/refspec/config selection of its own.
#
# Nobody watches this process, so Git may not ask anyone anything: a missing
# credential fails the push instead of waiting for it.
export GIT_TERMINAL_PROMPT=0 SSH_ASKPASS_REQUIRE=never
unset GIT_ASKPASS SSH_ASKPASS
exec timeout --kill-after=5 90 git "$@"
