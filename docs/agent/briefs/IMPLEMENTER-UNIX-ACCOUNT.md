# Implementer and reviewer rule · Unix account `kavan` (mandatory)

Every Watchtower agent brief incorporates this section. **Violations are grounds for reject** even when tests pass under the wrong account.

## Why

Sessions may run as **`kavan2`**, **`kavan3`**, **`kavan4`**, or other usernames—not **`kavan`**. `~/Projects` often symlinks into **`/home/kavan/Projects`**, but **ownership**, **`~/.nvm`**, global **`npm install -g`**, **`WATCHTOWER_DATA_HOME` / XDG**, and **`nvb dist`** artifacts follow the login that ran the command.

Watchtower **RT-08** proofs (`npm install -g ./dist`, isolated prefix, `nvb dist`) and Mediora lane repros assume **`kavan`**’s home layout.

## Strict rules

1. **Identify first.** Run `whoami`. If not `kavan`, do not use the agent login as execution identity.

2. **Execute everything as `kavan`.** All edits, `nvb build` / `nvb test` / `nvb dist`, `npm install -g`, `wt` commands, and writes under `/home/kavan/` use passwordless **`sudo -iu kavan`**:

   ```sh
   sudo -iu kavan bash -lc 'cd /home/kavan/Projects/watchtower && <command>'
   ```

   Mediora repro:

   ```sh
   sudo -iu kavan bash -lc 'cd /home/kavan/Projects/mediora && <command>'
   ```

3. **Canonical paths.** Prefer `/home/kavan/Projects/watchtower` and `/home/kavan/Projects/mediora`. Load nvm inside the `kavan` shell: `source /home/kavan/.nvm/nvm.sh`.

4. **Ownership before handoff.** Repo trees and new files under `/home/kavan/Projects/watchtower` (and touched Mediora paths during repro) must be **`kavan:kavan`**. Data-home staging under `~/.local/share/watchtower` must remain **`kavan`**-owned.

5. **Evidence.** Handoff notes must state execution identity (`kavan` via sudo if needed) and ownership verification.

## Brief authors

Add immediately after **Pre-flight**:

> **Unix account (mandatory):** Follow [IMPLEMENTER-UNIX-ACCOUNT.md](IMPLEMENTER-UNIX-ACCOUNT.md). Use `sudo -iu kavan` when `whoami` ≠ `kavan`; hand off with **`kavan:kavan` ownership**.